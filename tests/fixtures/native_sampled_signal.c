#include "load_model.h"
#include <assert.h>

static size_t find(model_api *api, uint32_t kind, const rt_sym_bytes *path,
                   size_t length, const char *member) {
    size_t index;
    assert(api->lookup(kind, path, length, model_bytes(member), &index) == RT_SYM_OK);
    return index;
}

static void sample(model_api *api, rt_sym_model *model, size_t signal, size_t alias,
                   const size_t *state) {
    double time, y, y_alias, x = 0;
    assert(api->time(model, &time) == RT_SYM_OK);
    assert(api->value(model, RT_SYM_SIGNAL, signal, &y) == RT_SYM_OK);
    assert(api->value(model, RT_SYM_SIGNAL, alias, &y_alias) == RT_SYM_OK);
    assert(y == y_alias);
    if (state) assert(api->value(model, RT_SYM_STATE, *state, &x) == RT_SYM_OK);
    printf("%.17g %.17g %.17g\n", time, y, x);
}

int main(int argc, char **argv) {
    assert(argc == 3);
    model_api api;
    assert(load_model_library(&api, argv[1]));
    assert(api.create_with_solver);
    const rt_sym_bytes wave[] = {model_bytes("wave"), model_bytes("source")};
    const size_t y = find(&api, RT_SYM_SIGNAL, wave, 2, "y");
    const size_t alias = find(&api, RT_SYM_SIGNAL, wave, 1, "y");
    const uint32_t solvers[] = {RT_SYM_SOLVER_EULER, RT_SYM_SOLVER_RK4};
    const double coarse[] = {0.5, 0.5, 0.5};
    const double quarter[] = {0.25, 0.25, 0.25, 0.25, 0.25, 0.25};
    const double variable[] = {0.125, 0.125, 0.5, 0.25};
    for (size_t solver = 0; solver < sizeof(solvers) / sizeof(*solvers); ++solver) {
        if (strcmp(argv[2], "ordinary") == 0) {
            const rt_sym_bytes integral[] = {model_bytes("integral")};
            const size_t x = find(&api, RT_SYM_STATE, integral, 1, "x");
            const double *schedules[] = {coarse, quarter, variable};
            const size_t counts[] = {3, 6, 4};
            for (size_t run = 0; run < 3; ++run) {
                rt_sym_model *model = NULL;
                assert(api.create_with_solver(solvers[solver], &model) == RT_SYM_OK);
                sample(&api, model, y, alias, &x);
                for (size_t i = 0; i < counts[run]; ++i) {
                    assert(api.step(model, schedules[run][i]) == RT_SYM_OK);
                    sample(&api, model, y, alias, &x);
                }
                api.destroy(model);
            }
        } else {
            rt_sym_model *model = NULL;
            assert(api.create_with_solver(solvers[solver], &model) == RT_SYM_OK);
            sample(&api, model, y, alias, NULL);
            if (strcmp(argv[2], "adjacent") == 0) {
                assert(api.step(model, 1) == RT_SYM_OK);
                sample(&api, model, y, alias, NULL);
                assert(api.step(model, 0x1p-52) == RT_SYM_OK);
            } else {
                assert(strcmp(argv[2], "extreme") == 0);
                assert(api.step(model, 0x1p+1022) == RT_SYM_OK);
            }
            sample(&api, model, y, alias, NULL);
            api.destroy(model);
        }
    }
    close_library(api.library);
    return 0;
}
