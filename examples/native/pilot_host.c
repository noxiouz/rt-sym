#include "load_model.h"
#include <math.h>
#include <stdio.h>
#include <stdlib.h>

static void check(int32_t status, const char *operation) {
    if (status != RT_SYM_OK) {
        fprintf(stderr, "%s failed with status %d\n", operation, (int)status);
        exit(1);
    }
}

int main(int argc, char **argv) {
    if (argc != 2 && (argc != 3 || strcmp(argv[2], "rk4") != 0)) {
        fprintf(stderr, "usage: pilot_host PATH_TO_EXPORTED_LIBRARY [rk4]\n");
        return 2;
    }
    model_api api;
    if (!load_model_library(&api, argv[1])) return 1;
    rt_sym_model *model = NULL;
    if (argc == 3) {
        if (!api.create_with_solver) {
            fprintf(stderr, "The library does not export rt_sym_create_with_solver\n");
            close_library(api.library);
            return 1;
        }
        check(api.create_with_solver(RT_SYM_SOLVER_RK4, &model), "create with RK4");
    } else {
        check(api.create(&model), "create");
    }

    const rt_sym_bytes plant[] = {model_bytes("plant")};
    const rt_sym_bytes force[] = {model_bytes("force")};
    const rt_sym_bytes integral[] = {model_bytes("controller"), model_bytes("integral")};
    size_t position, applied_force, integral_state;
    check(api.lookup(RT_SYM_SIGNAL, plant, 1, model_bytes("q"), &position), "find position");
    check(api.lookup(RT_SYM_SIGNAL, force, 1, model_bytes("y"), &applied_force), "find force");
    check(api.lookup(RT_SYM_STATE, integral, 2, model_bytes("x"), &integral_state),
          "find controller integral");

    puts("time_s position_m integral force_N");
    for (unsigned index = 0; index <= 1000; ++index) {
        if (index != 0) check(api.step(model, 0.001), "step");
        if (index % 250 != 0) continue;
        double time, q, z, force_value;
        check(api.time(model, &time), "time");
        check(api.value(model, RT_SYM_SIGNAL, position, &q), "read position");
        check(api.value(model, RT_SYM_STATE, integral_state, &z), "read integral");
        check(api.value(model, RT_SYM_SIGNAL, applied_force, &force_value), "read force");
        printf("%.17g %.17g %.17g %.17g\n", time, q, z, force_value);
        if (index == 0 && force_value != 2.0) {
            fprintf(stderr, "expected initial force of 2 N\n");
            return 1;
        }
        if (index == 1000 && (fabs(time - 1.0) > 1e-12 ||
                              fabs(q - (1.0 - 1.5 / exp(1.0))) > 0.001)) {
            fprintf(stderr, "position fell outside the pilot tolerance\n");
            return 1;
        }
    }

    api.destroy(model);
    close_library(api.library);
    return 0;
}
