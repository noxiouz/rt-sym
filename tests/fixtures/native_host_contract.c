#include "load_model.h"
#include <assert.h>
#include <math.h>

static size_t find(model_api *api, uint32_t kind, const rt_sym_bytes *path,
                   size_t count, const char *member) {
    size_t index = 0;
    assert(api->lookup(kind, path, count, model_bytes(member), &index) == RT_SYM_OK);
    return index;
}

static int same_bytes(rt_sym_bytes first, rt_sym_bytes second) {
    return first.length == second.length && !memcmp(first.data, second.data, first.length);
}

typedef struct {
    size_t differentiator;
    size_t guard;
    size_t driven;
    size_t quiet;
    size_t alias;
} indices;

static double read_value(model_api *api, const rt_sym_model *model, uint32_t kind, size_t index) {
    double value = NAN;
    assert(api->value(model, kind, index, &value) == RT_SYM_OK);
    return value;
}

static void print_sample(model_api *api, const rt_sym_model *model, indices channels) {
    double time = NAN;
    assert(api->time(model, &time) == RT_SYM_OK);
    printf("%.17g %.17g %.17g %.17g %.17g %.17g\n", time,
           read_value(api, model, RT_SYM_SIGNAL, channels.differentiator),
           read_value(api, model, RT_SYM_STATE, channels.guard),
           read_value(api, model, RT_SYM_STATE, channels.driven),
           read_value(api, model, RT_SYM_STATE, channels.quiet),
           read_value(api, model, RT_SYM_SIGNAL, channels.alias));
}

int main(int argc, char **argv) {
    assert(argc == 2);
    model_api api;
    assert(load_model_library(&api, argv[1]));

    const rt_sym_bytes diff[] = {model_bytes("rate")};
    const rt_sym_bytes guard[] = {model_bytes("guard")};
    const rt_sym_bytes driven[] = {model_bytes("left.axis"), model_bytes("integral")};
    const rt_sym_bytes quiet[] = {model_bytes("right"), model_bytes("integral")};
    const rt_sym_bytes alias[] = {model_bytes("left.axis")};
    const rt_sym_bytes dotted[] = {model_bytes("left.axis.integral")};
    indices channels = {
        find(&api, RT_SYM_SIGNAL, diff, 1, "y"),
        find(&api, RT_SYM_STATE, guard, 1, "x"),
        find(&api, RT_SYM_STATE, driven, 2, "x"),
        find(&api, RT_SYM_STATE, quiet, 2, "x"),
        find(&api, RT_SYM_SIGNAL, alias, 1, "cmd:\xCE\xBC")
    };
    size_t that_signal = find(&api, RT_SYM_SIGNAL, dotted, 1, "y");
    size_t nested_signal = find(&api, RT_SYM_SIGNAL, driven, 2, "y");
    assert(that_signal != nested_signal && channels.driven != channels.quiet);
    size_t count = 0;
    rt_sym_bytes segment, member;
    assert(api.name_count(RT_SYM_SIGNAL) > 5);
    assert(api.name_count(RT_SYM_STATE) == 3);
    assert(api.name(RT_SYM_STATE, channels.driven, &count, &member) == RT_SYM_OK);
    assert(count == 2 && same_bytes(member, model_bytes("x")));
    assert(api.name_segment(RT_SYM_STATE, channels.driven, 0, &segment) == RT_SYM_OK);
    assert(same_bytes(segment, driven[0]));
    assert(api.name_segment(RT_SYM_STATE, channels.driven, 1, &segment) == RT_SYM_OK);
    assert(same_bytes(segment, driven[1]));
    assert(api.name_segment(RT_SYM_STATE, channels.driven, 2, &segment) == RT_SYM_NOT_FOUND);
    assert(api.name(RT_SYM_SIGNAL, channels.alias, &count, &member) == RT_SYM_OK);
    assert(count == 1 && same_bytes(member, model_bytes("cmd:\xCE\xBC")));
    size_t untouched = 99;
    assert(api.lookup(RT_SYM_SIGNAL, NULL, 1, model_bytes("y"), &untouched) == RT_SYM_INVALID_ARGUMENT);
    assert(api.lookup(RT_SYM_SIGNAL, dotted, 1, model_bytes("unknown"), &untouched) == RT_SYM_NOT_FOUND);
    assert(untouched == 99);
    api.destroy(NULL);
    assert(api.create(NULL) == RT_SYM_INVALID_ARGUMENT);
    double not_written = 7.0;
    assert(api.time(NULL, &not_written) == RT_SYM_INVALID_ARGUMENT);
    assert(not_written == 7.0);

    rt_sym_model *first = NULL, *second = NULL;
    assert(api.create(&first) == RT_SYM_OK);
    assert(api.create(&second) == RT_SYM_OK);
    assert(read_value(&api, first, RT_SYM_SIGNAL, that_signal) == 5.0);
    assert(read_value(&api, first, RT_SYM_SIGNAL, nested_signal) == 0.0);
    print_sample(&api, first, channels);
    assert(api.step(first, 0.0) == RT_SYM_INVALID_ARGUMENT);
    assert(api.step(first, NAN) == RT_SYM_INVALID_ARGUMENT);
    // The proposed state reaches the guard's division by zero after the sampled output.
    assert(api.step(first, 1.0) == RT_SYM_NUMERICAL_ERROR);
    print_sample(&api, first, channels);
    assert(api.step(first, 0.5) == RT_SYM_OK);
    assert(read_value(&api, first, RT_SYM_SIGNAL, channels.differentiator) == 2.0);
    print_sample(&api, first, channels);
    print_sample(&api, second, channels);
    assert(api.step(second, 0.25) == RT_SYM_OK);
    assert(read_value(&api, second, RT_SYM_SIGNAL, channels.differentiator) == 4.0);
    print_sample(&api, second, channels);
    assert(api.step(first, 0.125) == RT_SYM_OK);
    print_sample(&api, first, channels);

    assert(api.create_with_solver);
    rt_sym_model *rk4 = first;
    assert(api.create_with_solver(UINT32_MAX, &rk4) == RT_SYM_INVALID_ARGUMENT);
    assert(rk4 == first);
    assert(api.create_with_solver(RT_SYM_SOLVER_RK4, NULL) == RT_SYM_INVALID_ARGUMENT);
    assert(api.create_with_solver(RT_SYM_SOLVER_RK4, &rk4) == RT_SYM_OK);
    print_sample(&api, rk4, channels);
    // k2 evaluates the changed input, then k3 reaches the guard singularity.
    assert(api.step(rk4, 1.0) == RT_SYM_NUMERICAL_ERROR);
    print_sample(&api, rk4, channels);
    assert(api.step(rk4, 0.5) == RT_SYM_OK);
    assert(read_value(&api, rk4, RT_SYM_SIGNAL, channels.differentiator) == 2.0);
    assert(fabs(read_value(&api, rk4, RT_SYM_STATE, channels.guard) - 1.0 / 9.0) < 1e-12);
    print_sample(&api, rk4, channels);
    api.destroy(rk4);

    api.destroy(first);
    api.destroy(second);
    close_library(api.library);
    return 0;
}
