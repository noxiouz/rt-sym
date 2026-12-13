#define _POSIX_C_SOURCE 200809L
#include "load_model.h"
#include "native_observation.h"
#include <errno.h>
#include <limits.h>
#include <stdlib.h>
#include <time.h>

static int advance(const model_api *api, rt_sym_model *model, rt_sym_observation *feed) {
    int32_t result = api->step(model, 1.0 / 1024.0);
    if (result != RT_SYM_OK) {
        fprintf(stderr, "Motor step failed with status %d\n", (int)result);
        return 0;
    }
    if (feed) (void)rt_sym_observe_capture(feed, model);
    return 1;
}

int main(int argc, char **argv) {
    char *end = NULL;
    errno = 0;
    long fd = argc == 5 ? strtol(argv[4], &end, 10) : -1;
    if (argc != 5 || (strcmp(argv[2], "euler") != 0 && strcmp(argv[2], "rk4") != 0) ||
        strcmp(argv[3], "--observe-fd") != 0 || errno || end == argv[4] || *end ||
        fd < 3 || fd > INT_MAX) {
        fprintf(stderr, "usage: observed_motor_host LIBRARY euler|rk4 --observe-fd FD\n");
        return 2;
    }
    model_api api;
    if (!load_model_library(&api, argv[1])) return 1;
    uint32_t solver = strcmp(argv[2], "rk4") == 0 ? RT_SYM_SOLVER_RK4 : RT_SYM_SOLVER_EULER;
    rt_sym_model *model = NULL;
    if (!api.create_with_solver || api.create_with_solver(solver, &model) != RT_SYM_OK) {
        fprintf(stderr, "Could not start motor with the requested solver\n");
        close_library(api.library);
        return 1;
    }

    unsigned step = 0;
    rt_sym_observation *feed = NULL;
    int result = 1;
    while (step < 384) {
        if (!advance(&api, model, NULL)) goto done;
        ++step;
    }
    const rt_sym_observation_api reads = { api.time, api.name_count, api.name, api.name_segment,
                                          api.value };
    feed = rt_sym_observe_attach((int)fd, &reads, model);
    if (!feed) fprintf(stderr, "Could not attach the observer. The local motor can still run.\n");

    char line[128];
    fprintf(stderr, "Host at step 384 (0.375 s). Press Enter here to advance to 3 s.\n");
    if (fgets(line, sizeof line, stdin)) {
        while (step < 3072) {
            if (!advance(&api, model, feed)) goto done;
            ++step;
            struct timespec delay = { .tv_nsec = 1000000 };
            nanosleep(&delay, NULL);
        }
        fprintf(stderr, "Host at step 3072 (3 s). Press Enter here to stop.\n");
        (void)fgets(line, sizeof line, stdin);
    }
    result = 0;
done:
    rt_sym_observe_detach(feed);
    api.destroy(model);
    close_library(api.library);
    return result;
}
