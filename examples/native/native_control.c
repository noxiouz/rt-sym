#define _POSIX_C_SOURCE 200809L
#ifdef __APPLE__
#define _DARWIN_C_SOURCE
#endif
#include "native_control.h"
#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <time.h>
#include <unistd.h>

enum { HELLO = 1, ACQUIRE, RENEW, PAUSE, STEP };
enum { OK, BUSY, NO_AUTHORITY, CONFLICT, MUST_PAUSE, STEP_FAILED };
enum { REQUEST_SIZE = 40, HEADER_SIZE = 56, LEASE_MS = 3000 };
#define SAFE_INTEGER UINT64_C(9007199254740991)

struct rt_sym_control {
    int fd, paused, granted, dirty;
    uint64_t session, epoch, lease, last_lease, revision, last_request;
    int64_t expires;
    unsigned last_action;
    rt_sym_observation *feed;
    size_t row_size, frame_size, rx_size, tx_offset, tx_left;
    uint8_t rx[REQUEST_SIZE], *tx, *receipt;
};

static uint64_t decode(const uint8_t *bytes, unsigned width) {
    uint64_t value = 0;
    for (unsigned i = 0; i < width; ++i) value |= (uint64_t)bytes[i] << (8 * i);
    return value;
}

static void encode(uint8_t *bytes, uint64_t value, unsigned width) {
    for (unsigned i = 0; i < width; ++i) bytes[i] = (uint8_t)(value >> (8 * i));
}

static int64_t now_ms(void) {
    struct timespec now;
    clock_gettime(CLOCK_MONOTONIC, &now);
    return (int64_t)now.tv_sec * 1000 + now.tv_nsec / 1000000;
}

static void drop_lease(rt_sym_control *control) {
    control->lease = 0;
    control->last_request = 0;
    ++control->revision;
    control->dirty = 1;
}

static void disconnect(rt_sym_control *control) {
    close(control->fd);
    control->fd = -1;
    control->granted = 0;
    drop_lease(control);
}

static int link_gone(rt_sym_control *control, int request_complete) {
    struct pollfd fd = { .fd = control->fd, .events = POLLIN };
    if (poll(&fd, 1, 0) <= 0) return 0;
    if (fd.revents & (POLLHUP | POLLERR | POLLNVAL)) return 1;
    if (!(fd.revents & POLLIN)) return 0;

    // Darwin can expose EOF as a readable socket without POLLHUP. Probe after
    // consuming the request so a queued frame cannot hide peer closure. The
    // peer may not pipeline another frame before receiving its reply.
    uint8_t byte;
    ssize_t count = recv(control->fd, &byte, 1, MSG_PEEK);
    return count == 0 || (count > 0 && request_complete) ||
        (count < 0 && errno != EAGAIN && errno != EWOULDBLOCK && errno != EINTR);
}

static int make_reply(rt_sym_control *control, uint64_t request, unsigned action, unsigned result,
                      uint32_t abi) {
    uint8_t *bytes = control->tx;
    if (!rt_sym_observe_boundary(control->feed, bytes + HEADER_SIZE, control->row_size)) {
        disconnect(control);
        return 0;
    }
    encode(bytes, control->row_size, 4);
    encode(bytes + 4, (unsigned)control->granted | ((unsigned)control->paused << 1), 4);
    encode(bytes + 8, control->session, 8);
    encode(bytes + 16, control->epoch, 8);
    encode(bytes + 24, control->lease, 8);
    encode(bytes + 32, request, 8);
    encode(bytes + 40, control->revision, 8);
    encode(bytes + 48, action, 2);
    encode(bytes + 50, result, 2);
    encode(bytes + 52, abi, 4);
    control->tx_offset = 0;
    control->tx_left = control->frame_size;
    control->dirty = 0;
    return 1;
}

rt_sym_control *rt_sym_control_open(int fd, rt_sym_observation *feed) {
    const size_t row_size = rt_sym_observe_row_size(feed);
    rt_sym_control *control = NULL;
    int flags = fcntl(fd, F_GETFL);
    if (!row_size || flags < 0 || fcntl(fd, F_SETFL, flags | O_NONBLOCK) < 0 ||
        fcntl(fd, F_SETFD, FD_CLOEXEC) < 0) goto fail;
#ifdef __APPLE__
    int enabled = 1;
    if (setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &enabled, sizeof enabled) != 0) goto fail;
#endif
    control = calloc(1, sizeof *control);
    if (!control) goto fail;
    control->fd = fd;
    control->feed = feed;
    control->row_size = row_size;
    control->frame_size = HEADER_SIZE + row_size;
    control->tx = malloc(control->frame_size);
    control->receipt = malloc(control->frame_size);
    if (!control->tx || !control->receipt) goto fail;
    return control;

fail:
    if (control) {
        free(control->tx);
        free(control->receipt);
        free(control);
    }
    close(fd);
    return NULL;
}

void rt_sym_control_grant(rt_sym_control *control) {
    if (control && control->fd >= 0 && control->epoch < SAFE_INTEGER) {
        ++control->epoch;
        control->granted = 1;
        drop_lease(control);
    }
}

void rt_sym_control_revoke(rt_sym_control *control) {
    if (control && control->granted) {
        control->granted = 0;
        drop_lease(control);
    }
}

void rt_sym_control_resume(rt_sym_control *control) {
    if (control) {
        control->paused = 0;
        control->granted = 0;
        drop_lease(control);
    }
}

int rt_sym_control_paused(const rt_sym_control *control) {
    return control && control->paused;
}

static void handle_request(rt_sym_control *control, rt_sym_control_step step, void *context) {
    const uint64_t session = decode(control->rx, 8);
    const uint64_t epoch = decode(control->rx + 8, 8);
    const uint64_t lease = decode(control->rx + 16, 8);
    const uint64_t request = decode(control->rx + 24, 8);
    const unsigned action = (unsigned)decode(control->rx + 32, 4);
    control->rx_size = 0;

    if (action == HELLO && !control->session && session && session <= SAFE_INTEGER) {
        control->session = session;
        (void)make_reply(control, 0, 0, OK, 0);
        return;
    }
    if (!control->session || session != control->session || action < ACQUIRE || action > STEP) {
        disconnect(control);
        return;
    }

    const int64_t now = now_ms();
    if (control->lease && now >= control->expires) drop_lease(control);
    // Check again after reading a completed frame. Closing the peer cancels
    // any complete request that is still waiting for this owner boundary.
    if (link_gone(control, 1)) {
        disconnect(control);
        return;
    }
    if (!control->granted || epoch != control->epoch || lease == 0 || lease > SAFE_INTEGER) {
        (void)make_reply(control, request, action, NO_AUTHORITY, 0);
        return;
    }
    if (action == ACQUIRE) {
        unsigned result = BUSY;
        if (!control->lease && lease > control->last_lease) {
            control->lease = lease;
            control->last_lease = lease;
            control->expires = now + LEASE_MS;
            ++control->revision;
            result = OK;
        }
        (void)make_reply(control, request, action, result, 0);
        return;
    }
    if (lease != control->lease) {
        (void)make_reply(control, request, action, NO_AUTHORITY, 0);
        return;
    }
    if (action == RENEW) {
        control->expires = now + LEASE_MS;
        (void)make_reply(control, request, action, OK, 0);
        return;
    }
    if (request == control->last_request && request != 0 && action == control->last_action) {
        memcpy(control->tx, control->receipt, control->frame_size);
        control->tx_offset = 0;
        control->tx_left = control->frame_size;
        return;
    }
    if (request == 0 || request <= control->last_request || request > SAFE_INTEGER) {
        (void)make_reply(control, request, action, CONFLICT, 0);
        return;
    }
    unsigned result = OK;
    uint32_t status = RT_SYM_OK;
    if (action == PAUSE) {
        control->paused = 1;
    } else if (!control->paused) {
        result = MUST_PAUSE;
    } else {
        if (link_gone(control, 1)) {
            disconnect(control);
            return;
        }
        status = (uint32_t)step(context);
        if (status != RT_SYM_OK) result = STEP_FAILED;
    }
    ++control->revision;
    control->last_request = request;
    control->last_action = action;
    if (make_reply(control, request, action, result, status)) {
        memcpy(control->receipt, control->tx, control->frame_size);
    }
}

void rt_sym_control_service(rt_sym_control *control, rt_sym_control_step step, void *context) {
    if (!control || control->fd < 0) return;
    if (control->lease && now_ms() >= control->expires) drop_lease(control);
    if (link_gone(control, 0)) {
        disconnect(control);
        return;
    }
    if (!control->tx_left && control->dirty && control->session &&
        !make_reply(control, 0, 0, OK, 0)) return;

    if (control->tx_left) {
#ifdef MSG_NOSIGNAL
        const int flags = MSG_NOSIGNAL;
#else
        const int flags = 0;
#endif
        ssize_t n = send(control->fd, control->tx + control->tx_offset, control->tx_left, flags);
        if (n > 0) {
            control->tx_offset += (size_t)n;
            control->tx_left -= (size_t)n;
        } else if (n == 0 || (errno != EAGAIN && errno != EWOULDBLOCK && errno != EINTR)) {
            disconnect(control);
        }
        return;
    }

    ssize_t n = read(control->fd, control->rx + control->rx_size, REQUEST_SIZE - control->rx_size);
    if (n > 0) {
        control->rx_size += (size_t)n;
        if (control->rx_size == REQUEST_SIZE) handle_request(control, step, context);
    } else if (n == 0 || (errno != EAGAIN && errno != EWOULDBLOCK && errno != EINTR)) {
        disconnect(control);
    }
}

void rt_sym_control_close(rt_sym_control *control) {
    if (!control) return;
    if (control->fd >= 0) close(control->fd);
    free(control->tx);
    free(control->receipt);
    free(control);
}
