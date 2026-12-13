#define _POSIX_C_SOURCE 200809L
#include "load_model.h"
#include "native_observation.h"
#include <assert.h>
#include <signal.h>
#include <time.h>
#include <unistd.h>

int main(int argc, char **argv) {
    assert(argc == 2);
    alarm(15);
    assert(signal(SIGPIPE, SIG_DFL) != SIG_ERR);
    model_api api;
    assert(load_model_library(&api, argv[1]));
    rt_sym_model *model = NULL, *other = NULL;
    assert(api.create_with_solver(RT_SYM_SOLVER_RK4, &model) == RT_SYM_OK);
    assert(api.create(&other) == RT_SYM_OK);
    const double step = 1.0 / 1024.0;
    for (unsigned i = 0; i < 384; ++i) assert(api.step(model, step) == RT_SYM_OK);

    int fd = dup(STDOUT_FILENO);
    assert(fd >= 0);
    close(STDOUT_FILENO);
    rt_sym_observation_api reads = { api.time, api.name_count, api.name, api.name_segment, api.value };
    rt_sym_observation *observation = rt_sym_observe_attach(fd, &reads, model);
    assert(observation);
    assert(rt_sym_observe_capture(observation, other) == -1);
    api.destroy(other);

    assert(getchar() == 'b');
    assert(api.step(model, -step) == RT_SYM_INVALID_ARGUMENT);
    double time;
    assert(api.time(model, &time) == RT_SYM_OK && time == 0.375);
    int queued = -1;
    for (unsigned i = 0; i < 1000; ++i) {
        assert(api.step(model, step) == RT_SYM_OK);
        queued = rt_sym_observe_capture(observation, model);
        assert(queued >= 0);
        if (i % 16 == 0) {
            // Give the worker a chance to fill the unread OS pipe, including
            // on systems with a larger initial capacity.
            struct timespec delay = {.tv_nsec = 1000000};
            nanosleep(&delay, NULL);
        }
    }
    assert(api.time(model, &time) == RT_SYM_OK);
    fprintf(stderr, "burst complete %d %.17g\n", queued, time);
    fflush(stderr);

    int action = getchar();
    if (action == 'l') {
        for (unsigned i = 0; i < 100; ++i) {
            assert(api.step(model, step) == RT_SYM_OK);
            assert(rt_sym_observe_capture(observation, model) >= 0);
        }
        assert(api.time(model, &time) == RT_SYM_OK);
        fprintf(stderr, "host continued %.17g\n", time);
    } else {
        assert(action == 'd');
    }
    rt_sym_observe_detach(observation);
    assert(signal(SIGPIPE, SIG_DFL) == SIG_DFL);
    api.destroy(model);
    close_library(api.library);
    return 0;
}
