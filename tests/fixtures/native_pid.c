#include "load_model.h"
#include <assert.h>

static size_t find(model_api *api, uint32_t kind, size_t length, const char *member) {
    const rt_sym_bytes path[] = {model_bytes("axis"), model_bytes("pid")};
    size_t index;
    assert(api->lookup(kind, path, length, model_bytes(member), &index) == RT_SYM_OK);
    return index;
}

static double read_value(model_api *api, rt_sym_model *model, uint32_t kind, size_t index) {
    double output;
    assert(api->value(model, kind, index, &output) == RT_SYM_OK);
    return output;
}

int main(int argc, char **argv) {
    assert(argc == 2 || (argc == 3 && strcmp(argv[2], "overflow") == 0));
    model_api api;
    assert(load_model_library(&api, argv[1]));
    assert(api.create_with_solver);
    const size_t filter = find(&api, RT_SYM_STATE, 2, "filter");
    const size_t integral = find(&api, RT_SYM_STATE, 2, "integral");
    const size_t y = find(&api, RT_SYM_SIGNAL, 2, "y");
    const size_t exposed = find(&api, RT_SYM_SIGNAL, 1, "y");
    const uint32_t solvers[] = {RT_SYM_SOLVER_EULER, RT_SYM_SOLVER_RK4};
    for (size_t solver = 0; solver < sizeof(solvers) / sizeof(*solvers); ++solver) {
        rt_sym_model *model = NULL;
        assert(api.create_with_solver(solvers[solver], &model) == RT_SYM_OK);
        if (argc == 3) assert(api.step(model, 0.5) == RT_SYM_NUMERICAL_ERROR);
        for (size_t index = 0; index <= 1; ++index) {
            double time;
            assert(api.time(model, &time) == RT_SYM_OK);
            const double output = read_value(&api, model, RT_SYM_SIGNAL, y);
            assert(read_value(&api, model, RT_SYM_SIGNAL, exposed) == output);
            printf("%.17g %.17g %.17g %.17g\n", time,
                   read_value(&api, model, RT_SYM_STATE, integral),
                   read_value(&api, model, RT_SYM_STATE, filter), output);
            if (index == 0) assert(api.step(model, 0.25) == RT_SYM_OK);
        }
        api.destroy(model);
    }
    close_library(api.library);
    return 0;
}
