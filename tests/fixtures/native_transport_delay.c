#include "load_model.h"
#include <assert.h>

static double value(model_api *api, rt_sym_model *model, uint32_t kind, size_t index) {
    double result;
    assert(api->value(model, kind, index, &result) == RT_SYM_OK);
    return result;
}

static double time_at(model_api *api, rt_sym_model *model) {
    double time;
    assert(api->time(model, &time) == RT_SYM_OK);
    return time;
}

static size_t lookup(model_api *api, uint32_t kind, const char *first,
                     const char *second, const char *member) {
    const rt_sym_bytes segments[] = {model_bytes(first), model_bytes(second)};
    size_t index;
    assert(api->lookup(kind, segments, *second ? 2 : 1, model_bytes(member), &index) == RT_SYM_OK);
    return index;
}

static void rollback(model_api *api) {
    const size_t lag = lookup(api, RT_SYM_SIGNAL, "lag", "", "y");
    const size_t guard = lookup(api, RT_SYM_SIGNAL, "guard", "", "y");
    const size_t x = lookup(api, RT_SYM_STATE, "plant", "", "x");
    rt_sym_model *model = NULL;
    assert(api->create_with_solver(RT_SYM_SOLVER_RK4, &model) == RT_SYM_OK);
    assert(api->step(model, 1.125) == RT_SYM_INVALID_ARGUMENT);
    assert(api->step(model, 1.0) == RT_SYM_NUMERICAL_ERROR);
    assert(value(api, model, RT_SYM_SIGNAL, guard) == -1.0);
    for (size_t sample = 0; sample <= 4; ++sample) {
        printf("%.17g %.17g %.17g\n", time_at(api, model),
               value(api, model, RT_SYM_SIGNAL, lag), value(api, model, RT_SYM_STATE, x));
        if (sample < 4) assert(api->step(model, 0.5) == RT_SYM_OK);
    }
    api->destroy(model);
}

int main(int argc, char **argv) {
    assert(argc == 3);
    model_api api;
    assert(load_model_library(&api, argv[1]));
    assert(api.create_with_solver);
    if (strcmp(argv[2], "rollback") == 0) {
        rollback(&api);
    } else {
        const int decimal = strcmp(argv[2], "decimal") == 0;
        const int variable = strcmp(argv[2], "variable") == 0;
        const size_t lag = lookup(&api, RT_SYM_SIGNAL, "actuator", "lag", "y");
        const size_t alias = lookup(&api, RT_SYM_SIGNAL, "actuator", "", "delayed");
        const size_t input = lookup(&api, RT_SYM_SIGNAL, "ramp", "", "u");
        const size_t x = lookup(&api, RT_SYM_STATE, "plant", "", "x");
        const size_t z = lookup(&api, RT_SYM_STATE, "ramp", "", "z");
        const double steps[] = {0.25, 0.125, 0.125, 0.1875};
        const uint32_t solvers[] = {RT_SYM_SOLVER_EULER, RT_SYM_SOLVER_RK4};
        for (size_t solver = 0; solver < sizeof(solvers) / sizeof(*solvers); ++solver) {
            rt_sym_model *model = NULL;
            assert(api.create_with_solver(solvers[solver], &model) == RT_SYM_OK);
            double prior = 0;
            const size_t count = decimal ? 24 : 4;
            for (size_t sample = 0; sample <= count; ++sample) {
                const double delayed = value(&api, model, RT_SYM_SIGNAL, lag);
                assert(value(&api, model, RT_SYM_SIGNAL, alias) == delayed);
                if (decimal) assert(delayed == prior);
                prior = value(&api, model, RT_SYM_SIGNAL, input);
                printf("%.17g %.17g %.17g %.17g\n", time_at(&api, model), delayed,
                       value(&api, model, RT_SYM_STATE, x), value(&api, model, RT_SYM_STATE, z));
                if (sample < count) {
                    const double step = decimal ? 0.1 : variable ? steps[sample] : 0.25;
                    assert(api.step(model, step) == RT_SYM_OK);
                }
            }
            api.destroy(model);
        }
    }
    close_library(api.library);
    return 0;
}
