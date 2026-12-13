#include "load_model.h"
#include <stdio.h>
#include <stdlib.h>

static void check(int32_t status, const char *operation) {
    if (status != RT_SYM_OK) {
        fprintf(stderr, "%s failed with status %d\n", operation, (int)status);
        exit(1);
    }
}

int main(int argc, char **argv) {
    if (argc != 3 || (strcmp(argv[2], "euler") != 0 && strcmp(argv[2], "rk4") != 0)) {
        fprintf(stderr, "usage: dc_motor_host PATH_TO_EXPORTED_LIBRARY euler|rk4\n");
        return 2;
    }
    model_api api;
    if (!load_model_library(&api, argv[1])) return 1;
    if (!api.create_with_solver) {
        fprintf(stderr, "The library does not export rt_sym_create_with_solver\n");
        close_library(api.library);
        return 1;
    }
    const uint32_t solver = strcmp(argv[2], "rk4") == 0 ? RT_SYM_SOLVER_RK4 : RT_SYM_SOLVER_EULER;
    rt_sym_model *model = NULL;
    check(api.create_with_solver(solver, &model), "create motor");

    const struct { const char *path; const char *member; } columns[] = {
        {"Command", "y"}, {"DC Motor", "angle"},
        {"Position Loop", "speed ref"}, {"DC Motor", "speed"},
        {"Speed Loop", "amps ref"}, {"DC Motor", "current"},
        {"Current Loop", "voltage"}, {"Load Step", "y"},
    };
    size_t slots[sizeof(columns) / sizeof(*columns)];
    for (size_t i = 0; i < sizeof(slots) / sizeof(*slots); ++i) {
        const rt_sym_bytes path[] = {model_bytes(columns[i].path)};
        check(api.lookup(RT_SYM_SIGNAL, path, 1, model_bytes(columns[i].member), &slots[i]),
              columns[i].member);
    }

    const double step = 1.0 / 1024.0;
    puts("index time_s angle_ref_rad angle_rad speed_ref_rad_s speed_rad_s current_ref_A current_A voltage_V load_Nm");
    for (unsigned index = 0; index <= 3072; ++index) {
        if (index != 0) check(api.step(model, step), "step");
        if (index != 0 && index != 384 && index != 1536 && index != 1600 && index != 3072) continue;
        double time;
        check(api.time(model, &time), "read time");
        if (time != (double)index * step) {
            fprintf(stderr, "expected time %.17g s at index %u, received %.17g s\n",
                    (double)index * step, index, time);
            api.destroy(model);
            close_library(api.library);
            return 1;
        }
        printf("%u %.17g", index, time);
        for (size_t i = 0; i < sizeof(slots) / sizeof(*slots); ++i) {
            double value;
            check(api.value(model, RT_SYM_SIGNAL, slots[i], &value), columns[i].member);
            printf(" %.17g", value);
        }
        putchar('\n');
    }
    api.destroy(model);
    close_library(api.library);
    return 0;
}
