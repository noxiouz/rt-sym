#include "load_model.h"
#include <assert.h>

int main(int argc, char **argv) {
    assert(argc == 2);
    model_api api;
    assert(load_model_library(&api, argv[1]));
    assert(api.create_with_solver);

    const rt_sym_bytes actuator[] = {model_bytes("actuator"), model_bytes("limit")};
    const rt_sym_bytes exposed[] = {model_bytes("actuator")};
    const rt_sym_bytes ramp[] = {model_bytes("ramp")};
    size_t limit, alias, state;
    assert(api.lookup(RT_SYM_SIGNAL, actuator, 2, model_bytes("y"), &limit) == RT_SYM_OK);
    assert(api.lookup(RT_SYM_SIGNAL, exposed, 1, model_bytes("limited"), &alias) == RT_SYM_OK);
    assert(api.lookup(RT_SYM_STATE, ramp, 1, model_bytes("x"), &state) == RT_SYM_OK);

    const uint32_t solvers[] = {RT_SYM_SOLVER_EULER, RT_SYM_SOLVER_RK4};
    for (size_t solver = 0; solver < sizeof(solvers) / sizeof(*solvers); ++solver) {
        rt_sym_model *model = NULL;
        assert(api.create_with_solver(solvers[solver], &model) == RT_SYM_OK);
        for (size_t sample = 0; sample <= 6; ++sample) {
            if (sample > 0) assert(api.step(model, 1.0) == RT_SYM_OK);
            double time, output, exposed_output, position;
            assert(api.time(model, &time) == RT_SYM_OK);
            assert(api.value(model, RT_SYM_SIGNAL, limit, &output) == RT_SYM_OK);
            assert(api.value(model, RT_SYM_SIGNAL, alias, &exposed_output) == RT_SYM_OK);
            assert(exposed_output == output);
            assert(api.value(model, RT_SYM_STATE, state, &position) == RT_SYM_OK);
            printf("%.17g %.17g %.17g\n", time, output, position);
        }
        api.destroy(model);
    }
    close_library(api.library);
    return 0;
}
