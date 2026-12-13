#define _POSIX_C_SOURCE 200809L
#ifdef __APPLE__
#define _DARWIN_C_SOURCE
#endif
#include "native_observation.h"
#include <errno.h>
#include <fcntl.h>
#include <math.h>
#include <poll.h>
#include <pthread.h>
#include <signal.h>
#include <stdatomic.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <time.h>
#include <unistd.h>

enum { PAYLOAD_LIMIT = 1024 * 1024, RING_SIZE = 32, DIRTY = 4, MAX_DEPTH = 1024 };
#define MAX_INDEX UINT64_C(9007199254740991)

typedef struct {
    int fd;
    pthread_t thread;
    atomic_uint head, tail, middle;
    atomic_bool stop;
    uint8_t *rows, *header;
    size_t row_len, header_len;
} transport;

struct rt_sym_observation {
    transport pipe;
    rt_sym_observation_api api;
    const rt_sym_model *model;
    uint64_t next_index;
    size_t signals, states;
    unsigned writer;
};

static void put_integer(uint8_t *bytes, uint64_t value, unsigned width) {
    for (unsigned i = 0; i < width; ++i) bytes[i] = (uint8_t)(value >> (8 * i));
}

static uint64_t row_index(const uint8_t *row) {
    uint64_t value = 0;
    for (unsigned i = 0; i < 8; ++i) value |= (uint64_t)row[i] << (8 * i);
    return value;
}

static void put_double(uint8_t *bytes, double value) {
    uint64_t bits;
    memcpy(&bits, &value, sizeof bits);
    put_integer(bytes, bits, 8);
}

static int append_uint(transport *pipe, size_t value) {
    if (value > UINT32_MAX || pipe->header_len > 12 + PAYLOAD_LIMIT - 4) return 0;
    put_integer(pipe->header + pipe->header_len, value, 4);
    pipe->header_len += 4;
    return 1;
}

static int append_bytes(transport *pipe, rt_sym_bytes str) {
    if (!append_uint(pipe, str.length) || str.length > 12 + PAYLOAD_LIMIT - pipe->header_len)
        return 0;
    if (str.length != 0) memcpy(pipe->header + pipe->header_len, str.data, str.length);
    pipe->header_len += str.length;
    return 1;
}

static int append_names(rt_sym_observation *feed, uint32_t kind, size_t count) {
    for (size_t i = 0; i < count; ++i) {
        size_t depth;
        rt_sym_bytes member;
        if (feed->api.name(kind, i, &depth, &member) != RT_SYM_OK ||
            depth > MAX_DEPTH || !append_uint(&feed->pipe, depth)) return 0;
        for (size_t j = 0; j < depth; ++j) {
            rt_sym_bytes segment;
            if (feed->api.name_segment(kind, i, j, &segment) != RT_SYM_OK ||
                !append_bytes(&feed->pipe, segment)) return 0;
        }
        if (!append_bytes(&feed->pipe, member)) return 0;
    }
    return 1;
}

static int read_boundary(const rt_sym_observation *feed, uint64_t index, uint8_t *row) {
    double time;
    if (feed->api.time(feed->model, &time) != RT_SYM_OK || !isfinite(time)) return 0;
    put_integer(row, index, 8);
    put_double(row + 8, time);
    for (size_t i = 0; i < feed->signals + feed->states; ++i) {
        double value;
        int is_signal = i < feed->signals;
        if (feed->api.value(feed->model, is_signal ? RT_SYM_SIGNAL : RT_SYM_STATE,
                            is_signal ? i : i - feed->signals, &value) != RT_SYM_OK ||
            !isfinite(value)) return 0;
        put_double(row + 16 + 8 * i, value);
    }
    return 1;
}

size_t rt_sym_observe_row_size(const rt_sym_observation *feed) {
    return feed ? feed->pipe.row_len : 0;
}

int rt_sym_observe_boundary(const rt_sym_observation *feed, uint8_t *row, size_t size) {
    return feed && row && size == feed->pipe.row_len && feed->next_index != 0 &&
        read_boundary(feed, feed->next_index - 1, row);
}

int rt_sym_observe_capture(rt_sym_observation *feed, const rt_sym_model *model) {
    if (!feed || model != feed->model || feed->next_index > MAX_INDEX) return -1;
    transport *pipe = &feed->pipe;
    uint8_t *row = pipe->rows + (RING_SIZE + feed->writer) * pipe->row_len;
    if (!read_boundary(feed, feed->next_index++, row)) return -1;

    unsigned head = atomic_load_explicit(&pipe->head, memory_order_relaxed);
    int queued = head - atomic_load_explicit(&pipe->tail, memory_order_acquire) < RING_SIZE;
    if (queued) {
        memcpy(pipe->rows + (head % RING_SIZE) * pipe->row_len, row, pipe->row_len);
        atomic_store_explicit(&pipe->head, head + 1, memory_order_release);
    }

    // The writer and reader each own a private slot. An atomic swap hands
    // ownership through the third slot, replacing any undelivered latest row.
    feed->writer = atomic_exchange_explicit(&pipe->middle, feed->writer | DIRTY,
                                            memory_order_acq_rel) & ~DIRTY;
    return queued;
}

static int64_t milliseconds(void) {
    struct timespec now;
    clock_gettime(CLOCK_MONOTONIC, &now);
    return (int64_t)now.tv_sec * 1000 + now.tv_nsec / 1000000;
}

static int within_deadline(transport *pipe, int64_t *deadline) {
    if (!atomic_load_explicit(&pipe->stop, memory_order_acquire)) return 1;
    int64_t now = milliseconds();
    if (!*deadline) *deadline = now + 200;
    return now < *deadline;
}

static int wait_for_pipe(transport *pipe, short events) {
    struct pollfd descriptor = { .fd = pipe->fd, .events = events };
    int ready = poll(&descriptor, 1, 5);
    return ready < 0 ? errno == EINTR : !(descriptor.revents & (POLLERR | POLLHUP | POLLNVAL));
}

static int send_bytes(transport *pipe, const uint8_t *bytes, size_t len, int64_t *deadline) {
    while (len != 0 && within_deadline(pipe, deadline)) {
        ssize_t count = write(pipe->fd, bytes, len);
        if (count > 0) {
            bytes += count;
            len -= (size_t)count;
        } else if (count < 0 && errno == EINTR) {
            continue;
        } else if (count < 0 && (errno == EAGAIN || errno == EWOULDBLOCK)) {
            if (!wait_for_pipe(pipe, POLLOUT)) break;
        } else {
            break;
        }
    }
    return len == 0;
}

static void *forward_rows(void *arg) {
    transport *pipe = arg;
    sigset_t signals;
    sigemptyset(&signals);
    sigaddset(&signals, SIGPIPE);
    int64_t deadline = 0;
    unsigned reader = 1, tail = 0;
    uint64_t last_sent = 0;
    int sent_any = 0, have_latest = 0;
    if (pthread_sigmask(SIG_BLOCK, &signals, NULL) != 0 ||
        !send_bytes(pipe, pipe->header, pipe->header_len, &deadline)) goto done;
    while (within_deadline(pipe, &deadline)) {
        if (tail == atomic_load_explicit(&pipe->head, memory_order_acquire) &&
            (atomic_load_explicit(&pipe->middle, memory_order_acquire) & DIRTY)) {
            reader = atomic_exchange_explicit(&pipe->middle, reader, memory_order_acq_rel) & ~DIRTY;
            have_latest = 1;
        }
        // A writer queues before publishing its mailbox. Check the queue again
        // after acquiring the mailbox so older FIFO rows remain in sequence.
        int queued = tail != atomic_load_explicit(&pipe->head, memory_order_acquire);
        if (queued || have_latest) {
            unsigned slot = queued ? tail % RING_SIZE : RING_SIZE + reader;
            const uint8_t *row = pipe->rows + slot * pipe->row_len;
            uint64_t index = row_index(row);
            if (!sent_any || index > last_sent) {
                if (!send_bytes(pipe, row, pipe->row_len, &deadline)) break;
                last_sent = index;
                sent_any = 1;
            }
            if (queued) atomic_store_explicit(&pipe->tail, ++tail, memory_order_release);
            else have_latest = 0;
        } else if (deadline || !wait_for_pipe(pipe, 0)) {
            break;
        }
    }
done:
    close(pipe->fd);
    return NULL;
}

rt_sym_observation *rt_sym_observe_attach(int fd, const rt_sym_observation_api *api,
                                        const rt_sym_model *model) {
    _Static_assert(sizeof(double) == sizeof(uint64_t), "binary64 double required");
    rt_sym_observation *feed = NULL;
    struct stat info;
    int flags = fcntl(fd, F_GETFL);
    if (!api || !model || !api->time || !api->name_count || !api->name ||
        !api->name_segment || !api->value || flags < 0 || (flags & O_ACCMODE) != O_WRONLY ||
        fstat(fd, &info) != 0 || !S_ISFIFO(info.st_mode) ||
        fcntl(fd, F_SETFL, flags | O_NONBLOCK) != 0 || fcntl(fd, F_SETFD, FD_CLOEXEC) != 0)
        goto fail;
#ifdef __APPLE__
    // Darwin can deliver a pipe's SIGPIPE even with a thread-local mask.
    if (fcntl(fd, F_SETNOSIGPIPE, 1) != 0) goto fail;
#endif

    feed = calloc(1, sizeof *feed);
    if (!feed) goto fail;
    feed->api = *api;
    feed->model = model;
    feed->signals = api->name_count(RT_SYM_SIGNAL);
    feed->states = api->name_count(RT_SYM_STATE);
    size_t max_values = (PAYLOAD_LIMIT - 16) / 8;
    if (feed->signals > max_values || feed->states > max_values - feed->signals) goto fail;

    transport *pipe = &feed->pipe;
    pipe->fd = fd;
    pipe->row_len = 16 + 8 * (feed->signals + feed->states);
    atomic_init(&pipe->head, 0);
    atomic_init(&pipe->tail, 0);
    atomic_init(&pipe->middle, 2);
    atomic_init(&pipe->stop, 0);
    if (!atomic_is_lock_free(&pipe->head) || !atomic_is_lock_free(&pipe->tail) ||
        !atomic_is_lock_free(&pipe->middle) || !atomic_is_lock_free(&pipe->stop)) goto fail;

    pipe->rows = malloc((RING_SIZE + 3) * pipe->row_len);
    pipe->header = malloc(12 + PAYLOAD_LIMIT);
    if (!pipe->rows || !pipe->header) goto fail;
    memcpy(pipe->header, "RTSYMOB\x01", 8);
    pipe->header_len = 12;
    if (!append_uint(pipe, feed->signals) || !append_uint(pipe, feed->states) ||
        !append_names(feed, RT_SYM_SIGNAL, feed->signals) ||
        !append_names(feed, RT_SYM_STATE, feed->states) ||
        rt_sym_observe_capture(feed, model) < 0) goto fail;
    put_integer(pipe->header + 8, pipe->header_len - 12, 4);
    if (pthread_create(&pipe->thread, NULL, forward_rows, pipe) != 0) goto fail;
    return feed;

fail:
    if (feed) {
        free(feed->pipe.rows);
        free(feed->pipe.header);
        free(feed);
    }
    close(fd);
    return NULL;
}

void rt_sym_observe_detach(rt_sym_observation *feed) {
    if (!feed) return;
    transport *pipe = &feed->pipe;
    atomic_store_explicit(&pipe->stop, 1, memory_order_release);
    pthread_join(pipe->thread, NULL);
    free(pipe->rows);
    free(pipe->header);
    free(feed);
}
