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
    const rt_sym_bytes integral[] = {model_bytes("integral")};
    const rt_sym_bytes previous[] = {model_bytes("previous")};
    const rt_sym_bytes link[] = {model_bytes("link"), model_bytes("pack"), model_bytes("join")};
    const rt_sym_bytes left[] = {model_bytes("left"), model_bytes("lanes")};
    const rt_sym_bytes right[] = {model_bytes("right"), model_bytes("lanes")};
    const size_t x = find(&api, RT_SYM_STATE, integral, 1, "x");
    const size_t d = find(&api, RT_SYM_SIGNAL, previous, 1, "y");
    const size_t first[] = {
        find(&api, RT_SYM_SIGNAL, link, 3, "y[1]"),
        find(&api, RT_SYM_SIGNAL, link, 2, "bus[1]"),
        find(&api, RT_SYM_SIGNAL, link, 1, "bus[1]"),
        find(&api, RT_SYM_SIGNAL, left, 2, "y1"),
        find(&api, RT_SYM_SIGNAL, right, 2, "y1"),
    };
    const size_t second[] = {
        find(&api, RT_SYM_SIGNAL, link, 3, "y[2]"),
        find(&api, RT_SYM_SIGNAL, link, 2, "bus[2]"),
        find(&api, RT_SYM_SIGNAL, link, 1, "bus[2]"),
        find(&api, RT_SYM_SIGNAL, left, 2, "y2"),
        find(&api, RT_SYM_SIGNAL, right, 2, "y2"),
    };
    const uint32_t solvers[] = {RT_SYM_SOLVER_EULER, RT_SYM_SOLVER_RK4};
    for (size_t solver = 0; solver < sizeof(solvers) / sizeof(*solvers); ++solver) {
        rt_sym_model *model = NULL;
        assert(api.create_with_solver(solvers[solver], &model) == RT_SYM_OK);
        for (size_t index = 0; index <= 4; ++index) {
            double time;
            assert(api.time(model, &time) == RT_SYM_OK);
            const double position = value(&api, model, RT_SYM_STATE, x);
            const double delayed = value(&api, model, RT_SYM_SIGNAL, d);
            for (size_t lane = 0; lane < sizeof(first) / sizeof(*first); ++lane) {
                assert(value(&api, model, RT_SYM_SIGNAL, first[lane]) == position);
                assert(value(&api, model, RT_SYM_SIGNAL, second[lane]) == delayed);
            }
            printf("%.17g %.17g %.17g\n", time, position, delayed);
            if (index < 4) assert(api.step(model, 0.25) == RT_SYM_OK);
        }
        api.destroy(model);
        assert(api.create_with_solver(solvers[solver], &model) == RT_SYM_OK);
        assert(value(&api, model, RT_SYM_SIGNAL, first[2]) == 3.0);
        assert(value(&api, model, RT_SYM_SIGNAL, second[2]) == -2.0);
        api.destroy(model);
    }
    close_library(api.library);
    return 0;
}
