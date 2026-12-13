#include "load_model.h"
#include <assert.h>

static size_t find(model_api *api, uint32_t kind, const rt_sym_bytes *path,
                   size_t length, const char *member) {
    size_t index;
    assert(api->lookup(kind, path, length, model_bytes(member), &index) == RT_SYM_OK);
    return index;
}

static double value(model_api *api, rt_sym_model *model, uint32_t kind, size_t index) {
    double number;
    assert(api->value(model, kind, index, &number) == RT_SYM_OK);
    return number;
}

int main(int argc, char **argv) {
    assert(argc == 2);
    model_api api;
    assert(load_model_library(&api, argv[1]));
    assert(api.create_with_solver);
    const rt_sym_bytes filter[] = {model_bytes("channel"), model_bytes("filter")};
    const size_t x0 = find(&api, RT_SYM_STATE, filter, 2, "x0");
    const size_t x1 = find(&api, RT_SYM_STATE, filter, 2, "x1");
    const size_t y = find(&api, RT_SYM_SIGNAL, filter, 2, "y");
    const size_t alias = find(&api, RT_SYM_SIGNAL, filter, 1, "y");
    const uint32_t solvers[] = {RT_SYM_SOLVER_EULER, RT_SYM_SOLVER_RK4};
    for (size_t solver = 0; solver < sizeof(solvers) / sizeof(*solvers); ++solver) {
        rt_sym_model *model = NULL;
        assert(api.create_with_solver(solvers[solver], &model) == RT_SYM_OK);
        for (size_t index = 0; index <= 1; ++index) {
            double time;
            assert(api.time(model, &time) == RT_SYM_OK);
            const double output = value(&api, model, RT_SYM_SIGNAL, y);
            assert(value(&api, model, RT_SYM_SIGNAL, alias) == output);
            printf("%.17g %.17g %.17g %.17g\n", time,
                   value(&api, model, RT_SYM_STATE, x0),
                   value(&api, model, RT_SYM_STATE, x1), output);
            if (index == 0) assert(api.step(model, 0.5) == RT_SYM_OK);
        }
        api.destroy(model);
    }
    close_library(api.library);
    return 0;
}
