#include "load_model.h"
#include <assert.h>
#include <stdlib.h>

static void print_bytes(rt_sym_bytes value) {
    putchar('"');
    for (size_t i = 0; i < value.length; i++) {
        printf("%02x", (unsigned)value.data[i]);
    }
    putchar('"');
}

static void report(model_api *api, rt_sym_model *model, int32_t status) {
    printf("{\"status\":%d", status);
    if (!model) {
        puts("}");
        return;
    }
    double time;
    assert(api->time(model, &time) == RT_SYM_OK);
    printf(",\"time\":%.17g", time);
    for (uint32_t kind = RT_SYM_SIGNAL; kind <= RT_SYM_STATE; kind++) {
        printf(",\"%s\":[", kind == RT_SYM_SIGNAL ? "signal" : "state");
        for (size_t i = 0; i < api->name_count(kind); i++) {
            if (i) putchar(',');
            size_t depth;
            rt_sym_bytes member;
            assert(api->name(kind, i, &depth, &member) == RT_SYM_OK);
            fputs("[[", stdout);
            for (size_t j = 0; j < depth; j++) {
                if (j) putchar(',');
                rt_sym_bytes segment;
                assert(api->name_segment(kind, i, j, &segment) == RT_SYM_OK);
                print_bytes(segment);
            }
            fputs("],", stdout);
            print_bytes(member);
            double value;
            assert(api->value(model, kind, i, &value) == RT_SYM_OK);
            printf(",%.17g]", value);
        }
        putchar(']');
    }
    puts("}");
}

int main(int argc, char **argv) {
    assert(argc >= 3);
    model_api api;
    assert(load_model_library(&api, argv[1]));
    assert(api.create_with_solver);
    assert(strcmp(argv[2], "euler") == 0 || strcmp(argv[2], "rk4") == 0);
    uint32_t solver = strcmp(argv[2], "rk4") == 0 ? RT_SYM_SOLVER_RK4 : RT_SYM_SOLVER_EULER;
    rt_sym_model *model = NULL;
    int32_t status = api.create_with_solver(solver, &model);
    assert((status == RT_SYM_OK) == (model != NULL));
    report(&api, model, status);
    if (model) {
        for (int i = 3; i < argc; i++) {
            char *end;
            unsigned long count = strtoul(argv[i], &end, 10);
            assert(*end == ':' && count > 0);
            char *interval = end + 1;
            double step = strtod(interval, &end);
            assert(end != interval && *end == '\0');
            for (unsigned long j = 0; j < count; j++) {
                status = api.step(model, step);
                if (status != RT_SYM_OK) break;
            }
            report(&api, model, status);
        }
        api.destroy(model);
    }
    close_library(api.library);
}
