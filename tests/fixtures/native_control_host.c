#define _POSIX_C_SOURCE 200809L
#include "load_model.h"
#include "native_control.h"
#include <assert.h>
#include <math.h>
#include <signal.h>
#include <stdlib.h>
#include <sys/socket.h>
#include <time.h>
#include <unistd.h>

enum { HELLO = 1, ACQUIRE, RENEW, PAUSE, STEP };
enum { OK, BUSY, NO_AUTHORITY, CONFLICT, MUST_PAUSE, STEP_FAILED };
enum { HEADER = 56 };

typedef struct {
    model_api api;
    rt_sym_model *model;
    rt_sym_observation *feed;
    rt_sym_control *control;
    unsigned attempts, successes;
    int disconnect_on_step, peer;
} fixture;

static uint64_t integer(const uint8_t *bytes, unsigned width) {
    uint64_t value = 0;
    for (unsigned i = 0; i < width; ++i) value |= (uint64_t)bytes[i] << (8 * i);
    return value;
}

static void put(uint8_t *bytes, uint64_t value, unsigned width) {
    for (unsigned i = 0; i < width; ++i) bytes[i] = (uint8_t)(value >> (8 * i));
}

static double value(const uint8_t *bytes) {
    uint64_t bits = integer(bytes, 8);
    double number;
    memcpy(&number, &bits, sizeof number);
    return number;
}

static int32_t step(void *context) {
    fixture *host = context;
    ++host->attempts;
    if (host->disconnect_on_step) {
        assert(close(host->peer) == 0);
        host->peer = -1;
    }
    int32_t status = host->api.step(host->model, 1.0 / 1024.0);
    if (status == RT_SYM_OK) {
        ++host->successes;
        assert(rt_sym_observe_capture(host->feed, host->model) >= 0);
    }
    return status;
}

static void send_request(fixture *host, unsigned action, uint64_t epoch,
                         uint64_t lease, uint64_t number) {
    uint8_t frame[40] = {0};
    put(frame, 27, 8);
    put(frame + 8, epoch, 8);
    put(frame + 16, lease, 8);
    put(frame + 24, number, 8);
    put(frame + 32, action, 4);
    assert(write(host->peer, frame, sizeof frame) == (ssize_t)sizeof frame);
}

static void read_all(int fd, uint8_t *bytes, size_t size) {
    while (size) {
        ssize_t n = read(fd, bytes, size);
        assert(n > 0);
        bytes += n;
        size -= (size_t)n;
    }
}

static void read_reply(fixture *host, uint8_t *reply, unsigned action, unsigned result) {
    for (int i = 0; i < 2; ++i) rt_sym_control_service(host->control, step, host);
    size_t size = rt_sym_observe_row_size(host->feed);
    read_all(host->peer, reply, size + HEADER);
    assert(integer(reply, 4) == size);
    assert(integer(reply + 8, 8) == 27);
    assert(integer(reply + 48, 2) == action);
    assert(integer(reply + 50, 2) == result);
}

static void request(fixture *host, uint8_t *reply, unsigned action, unsigned result,
                    uint64_t epoch, uint64_t lease, uint64_t number) {
    send_request(host, action, epoch, lease, number);
    read_reply(host, reply, action, result);
}

static void open_control(fixture *host, uint8_t *reply) {
    int sockets[2];
    assert(socketpair(AF_UNIX, SOCK_STREAM, 0, sockets) == 0);
    host->peer = sockets[1];
    host->control = rt_sym_control_open(sockets[0], host->feed);
    assert(host->control);
    rt_sym_control_grant(host->control);
    send_request(host, HELLO, 0, 0, 0);
    read_reply(host, reply, 0, OK);
    assert(integer(reply + 4, 4) == 1);
    request(host, reply, ACQUIRE, OK, 1, 1, 0);
    request(host, reply, PAUSE, OK, 1, 1, 1);
    assert(rt_sym_control_paused(host->control));
}

int main(int argc, char **argv) {
    assert(argc == 4);
    alarm(20);
    assert(signal(SIGPIPE, SIG_DFL) != SIG_ERR);
    fixture host = {0};
    assert(load_model_library(&host.api, argv[1]));
    uint32_t solver = strcmp(argv[2], "rk4") == 0 ? RT_SYM_SOLVER_RK4 : RT_SYM_SOLVER_EULER;
    assert(host.api.create_with_solver(solver, &host.model) == RT_SYM_OK);
    int failure = strcmp(argv[3], "overflow") == 0;
    const unsigned starting_index = failure ? 511 : 384;
    for (unsigned i = 0; i < starting_index; ++i) {
        assert(host.api.step(host.model, 1.0 / 1024.0) == RT_SYM_OK);
    }
    int pipe_ends[2];
    assert(pipe(pipe_ends) == 0);
    const rt_sym_observation_api reads = { host.api.time, host.api.name_count, host.api.name,
                                          host.api.name_segment, host.api.value };
    host.feed = rt_sym_observe_attach(pipe_ends[1], &reads, host.model);
    assert(host.feed);
    const size_t size = rt_sym_observe_row_size(host.feed) + HEADER;
    uint8_t *first = malloc(size), *reply = malloc(size);
    assert(first && reply);
    open_control(&host, reply);

    request(&host, first, STEP, failure ? STEP_FAILED : OK, 1, 1, 2);
    assert(integer(first + 52, 4) == (failure ? RT_SYM_NUMERICAL_ERROR : RT_SYM_OK));
    assert(integer(first + HEADER, 8) == (failure ? 0 : 1));
    assert(value(first + HEADER + 8) == (failure ? 511 : 385) / 1024.0);
    if (!failure) {
        const rt_sym_bytes path[] = { model_bytes("DC Motor") };
        size_t speed;
        assert(host.api.lookup(RT_SYM_SIGNAL, path, 1, model_bytes("speed"), &speed) == RT_SYM_OK);
        const double expected = solver == RT_SYM_SOLVER_RK4 ? 2.9054710975612699 : 2.9107946249039230;
        assert(fabs(value(first + HEADER + 16 + 8 * speed) - expected) < 1e-12);
    } else {
        assert(memcmp(first + HEADER, reply + HEADER, size - HEADER) == 0);
    }
    request(&host, reply, STEP, failure ? STEP_FAILED : OK, 1, 1, 2);
    assert(memcmp(first, reply, size) == 0);
    request(&host, reply, PAUSE, CONFLICT, 1, 1, 2);
    request(&host, reply, STEP, CONFLICT, 1, 1, 1);
    assert(host.attempts == 1);

    if (!failure && solver == RT_SYM_SOLVER_RK4) {
        const struct timespec until_expired = { .tv_sec = 3, .tv_nsec = 60000000 };
        send_request(&host, STEP, 1, 1, 3);
        nanosleep(&until_expired, NULL);
        read_reply(&host, reply, 0, OK);
        read_reply(&host, reply, STEP, NO_AUTHORITY);
        request(&host, reply, RENEW, NO_AUTHORITY, 1, 1, 0);
        request(&host, reply, ACQUIRE, BUSY, 1, 1, 0);
        request(&host, reply, ACQUIRE, OK, 1, 2, 0);

        send_request(&host, STEP, 1, 2, 1);
        rt_sym_control_revoke(host.control);
        read_reply(&host, reply, 0, OK);
        read_reply(&host, reply, STEP, NO_AUTHORITY);
        assert(host.attempts == 1 && rt_sym_control_paused(host.control));

        rt_sym_control_grant(host.control);
        read_reply(&host, reply, 0, OK);
        request(&host, reply, ACQUIRE, OK, 2, 3, 0);
        send_request(&host, STEP, 2, 3, 1);
        close(host.peer);
        rt_sym_control_service(host.control, step, &host);
        assert(host.attempts == 1 && rt_sym_control_paused(host.control));
        rt_sym_control_resume(host.control);
        assert(!rt_sym_control_paused(host.control));
        rt_sym_control_close(host.control);

        open_control(&host, reply);
        send_request(&host, STEP, 1, 1, 2);
        host.disconnect_on_step = 1;
        rt_sym_control_service(host.control, step, &host);
        rt_sym_control_service(host.control, step, &host);
        assert(host.attempts == 2 && host.successes == 2 && rt_sym_control_paused(host.control));
    } else {
        close(host.peer);
    }
    rt_sym_control_close(host.control);
    rt_sym_observe_detach(host.feed);
    close(pipe_ends[0]);
    host.api.destroy(host.model);
    close_library(host.api.library);
    free(reply);
    free(first);
    return 0;
}
