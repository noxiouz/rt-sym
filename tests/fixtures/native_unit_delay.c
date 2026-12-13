#include "load_model.h"
#include <assert.h>

static size_t lookup(model_api *api, uint32_t kind, const char *first,
                     const char *second, const char *member) {
    const rt_sym_bytes path[] = {model_bytes(first), model_bytes(second)};
    size_t index;
    assert(api->lookup(kind, path, *second ? 2 : 1, model_bytes(member), &index) == RT_SYM_OK);
    return index;
}

static double value(model_api *api, rt_sym_model *model, uint32_t kind, size_t index) {
    double number;
    assert(api->value(model, kind, index, &number) == RT_SYM_OK);
    return number;
}

static double time_at(model_api *api, rt_sym_model *model) {
    double time;
    assert(api->time(model, &time) == RT_SYM_OK);
    return time;
}

int main(int argc, char **argv) {
    assert(argc == 3);
    model_api api;
    assert(load_model_library(&api, argv[1]));
    assert(api.create_with_solver);
    const int decay = strcmp(argv[2], "decay") == 0;
    const int guarded = strcmp(argv[2], "guarded") == 0;
    const int mixed = strcmp(argv[2], "mixed") == 0;
    const size_t delay = lookup(&api, RT_SYM_SIGNAL, decay ? "lag" : "memory", decay ? "" : "lag", "y");
    const size_t alias = decay ? delay : lookup(&api, RT_SYM_SIGNAL, "memory", "", "y");
    const size_t plant = lookup(&api, RT_SYM_STATE, "plant", "", "x");
    const size_t transport = mixed ? lookup(&api, RT_SYM_SIGNAL, "transport", "", "y") : 0;
    const size_t rate = mixed ? lookup(&api, RT_SYM_SIGNAL, "rate", "", "y") : 0;
    const double strides[] = {0.25, 0.125, 0.5, 0.5};
    const size_t count = decay ? 2 : mixed ? 4 : 3;
    const uint32_t solvers[] = {RT_SYM_SOLVER_EULER, RT_SYM_SOLVER_RK4};
    for (size_t solver = guarded ? 1 : 0; solver < sizeof(solvers) / sizeof(*solvers); ++solver) {
        rt_sym_model *model = NULL;
        rt_sym_model *independent = NULL;
        assert(api.create_with_solver(solvers[solver], &model) == RT_SYM_OK);
        assert(api.create(&independent) == RT_SYM_OK);
        assert(api.step(model, 0.0) == RT_SYM_INVALID_ARGUMENT);
        if (guarded) {
            assert(api.step(model, 1.0) == RT_SYM_NUMERICAL_ERROR);
            assert(api.step(model, 2.0) == RT_SYM_NUMERICAL_ERROR);
        }
        if (mixed) assert(api.step(model, 1.125) == RT_SYM_INVALID_ARGUMENT);
        for (size_t index = 0; index <= count; ++index) {
            const double delayed = value(&api, model, RT_SYM_SIGNAL, delay);
            assert(value(&api, model, RT_SYM_SIGNAL, alias) == delayed);
            printf("%.17g %.17g %.17g", time_at(&api, model), delayed,
                   value(&api, model, RT_SYM_STATE, plant));
            if (mixed) {
                printf(" %.17g %.17g", value(&api, model, RT_SYM_SIGNAL, transport),
                       value(&api, model, RT_SYM_SIGNAL, rate));
            }
            putchar('\n');
            if (index < count) assert(api.step(model, decay ? 0.5 : strides[index]) == RT_SYM_OK);
        }
        assert(time_at(&api, independent) == 0.0);
        assert(value(&api, independent, RT_SYM_SIGNAL, delay) == (decay ? 0.0 : 1.0));
        assert(api.step(independent, 0.25) == RT_SYM_OK);
        assert(value(&api, independent, RT_SYM_SIGNAL, delay) == (decay ? 1.0 : 2.0));
        api.destroy(independent);
        api.destroy(model);
    }
    close_library(api.library);
    return 0;
}
