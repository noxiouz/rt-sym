#include "load_model.h"
#include <assert.h>
#include <math.h>

static size_t find(model_api *api, uint32_t kind, const rt_sym_bytes *path,
                   size_t length, const char *member) {
    size_t index;
    assert(api->lookup(kind, path, length, model_bytes(member), &index) == RT_SYM_OK);
    return index;
}

static double value(model_api *api, rt_sym_model *model, uint32_t kind, size_t index) {
    double result;
    assert(api->value(model, kind, index, &result) == RT_SYM_OK);
    return result;
}

static double time_at(model_api *api, rt_sym_model *model) {
    double at;
    assert(api->time(model, &at) == RT_SYM_OK);
    return at;
}

static void print_sample(model_api *api, rt_sym_model *model, size_t y, size_t alias, size_t x) {
    const double wave = value(api, model, RT_SYM_SIGNAL, y);
    assert(value(api, model, RT_SYM_SIGNAL, alias) == wave);
    printf("%.17g %.17g %.17g\n", time_at(api, model), wave, value(api, model, RT_SYM_STATE, x));
}

int main(int argc, char **argv) {
    assert(argc == 2 || (argc == 3 && strcmp(argv[2], "overflow") == 0));
    model_api api;
    assert(load_model_library(&api, argv[1]));
    assert(api.create_with_solver);
    const rt_sym_bytes wave[] = {model_bytes("wave"), model_bytes("sine")};
    const rt_sym_bytes integral[] = {model_bytes("integral")};
    const size_t x = find(&api, RT_SYM_STATE, integral, 1, "x");
    const size_t y = find(&api, RT_SYM_SIGNAL, wave, 2, "y");
    const size_t alias = find(&api, RT_SYM_SIGNAL, wave, 1, "y");
    const uint32_t solvers[] = {RT_SYM_SOLVER_EULER, RT_SYM_SOLVER_RK4};
    for (size_t solver = 0; solver < sizeof(solvers) / sizeof(*solvers); ++solver) {
        rt_sym_model *model = NULL;
        assert(api.create_with_solver(solvers[solver], &model) == RT_SYM_OK);
        print_sample(&api, model, y, alias, x);
        if (argc == 2) {
            for (size_t i = 0; i < 2; ++i) {
                assert(api.step(model, 0.5) == RT_SYM_OK);
                print_sample(&api, model, y, alias, x);
            }
            api.destroy(model);
            assert(api.create_with_solver(solvers[solver], &model) == RT_SYM_OK);
            const double quarter_wave[] = {2.0, 5.0, 2.0, -1.0, 2.0};
            for (size_t i = 0; i < sizeof(quarter_wave) / sizeof(*quarter_wave); ++i) {
                const double observed = value(&api, model, RT_SYM_SIGNAL, y);
                assert(fabs(observed - quarter_wave[i]) < 1e-12);
                assert(value(&api, model, RT_SYM_SIGNAL, alias) == observed);
                assert(time_at(&api, model) == (double)i * 0.25);
                if (i < 4) assert(api.step(model, 0.25) == RT_SYM_OK);
            }
        } else {
            rt_sym_model *fresh = NULL;
            assert(api.create_with_solver(solvers[solver], &fresh) == RT_SYM_OK);
            assert(api.step(fresh, 0.125) == RT_SYM_OK);
            for (size_t i = 0; i < 2; ++i) {
                const double step = i == 0 ? 1.0 : 0.5;
                if (i == 0 && solvers[solver] == RT_SYM_SOLVER_EULER) {
                    assert(api.step(model, step) == RT_SYM_OK);
                    assert(time_at(&api, model) == 1.0);
                    assert(value(&api, model, RT_SYM_SIGNAL, y) == 0.0);
                    assert(value(&api, model, RT_SYM_STATE, x) == 0.0);
                } else {
                    assert(api.step(model, step) == RT_SYM_NUMERICAL_ERROR);
                    assert(time_at(&api, model) == 0.0);
                    assert(value(&api, model, RT_SYM_SIGNAL, y) == 0.0);
                    assert(value(&api, model, RT_SYM_STATE, x) == 0.0);
                    assert(api.step(model, 0.125) == RT_SYM_OK);
                    assert(value(&api, model, RT_SYM_SIGNAL, y) == value(&api, fresh, RT_SYM_SIGNAL, y));
                    assert(value(&api, model, RT_SYM_STATE, x) == value(&api, fresh, RT_SYM_STATE, x));
                }
                print_sample(&api, model, y, alias, x);
                if (i == 0) {
                    api.destroy(model);
                    assert(api.create_with_solver(solvers[solver], &model) == RT_SYM_OK);
                }
            }
            api.destroy(fresh);
        }
        api.destroy(model);
    }
    close_library(api.library);
    return 0;
}
