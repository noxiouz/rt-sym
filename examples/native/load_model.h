#ifndef RT_SYM_LOAD_MODEL_H
#define RT_SYM_LOAD_MODEL_H

#include "rt_sym_model.h"
#include <stdio.h>
#include <string.h>

#ifdef _WIN32
#include <windows.h>
typedef HMODULE native_library;
#define open_library(path) LoadLibraryA(path)
#define find_symbol(library, name) GetProcAddress(library, name)
#define close_library(library) FreeLibrary(library)
#else
#include <dlfcn.h>
typedef void *native_library;
#define open_library(path) dlopen(path, RTLD_NOW | RTLD_LOCAL)
#define find_symbol(library, name) dlsym(library, name)
#define close_library(library) dlclose(library)
#endif

#define RT_SYM_SYMBOLS(X) \
    X(abi_version, uint32_t, (void)) \
    X(create, int32_t, (rt_sym_model **)) \
    X(destroy, void, (rt_sym_model *)) \
    X(step, int32_t, (rt_sym_model *, double)) \
    X(time, int32_t, (const rt_sym_model *, double *)) \
    X(name_count, size_t, (uint32_t)) \
    X(name, int32_t, (uint32_t, size_t, size_t *, rt_sym_bytes *)) \
    X(name_segment, int32_t, (uint32_t, size_t, size_t, rt_sym_bytes *)) \
    X(lookup, int32_t, (uint32_t, const rt_sym_bytes *, size_t, rt_sym_bytes, size_t *)) \
    X(value, int32_t, (const rt_sym_model *, uint32_t, size_t, double *))

typedef struct {
    native_library library;
    int32_t (*create_with_solver)(uint32_t, rt_sym_model **);
#define DECLARE(name, result, arguments) result (*name) arguments;
    RT_SYM_SYMBOLS(DECLARE)
#undef DECLARE
} model_api;

static inline int load_model_library(model_api *api, const char *path) {
    api->library = open_library(path);
    if (!api->library) {
        fprintf(stderr, "Could not load %s\n", path);
        return 0;
    }
#define LOAD(name, result, arguments) \
    api->name = (result (*) arguments)find_symbol(api->library, "rt_sym_" #name); \
    if (!api->name) { \
        fprintf(stderr, "Missing model export rt_sym_%s\n", #name); \
        close_library(api->library); \
        return 0; \
    }
    RT_SYM_SYMBOLS(LOAD)
#undef LOAD
    if (api->abi_version() != RT_SYM_ABI_VERSION) {
        fprintf(stderr, "Unsupported model ABI version\n");
        close_library(api->library);
        return 0;
    }
    api->create_with_solver = (int32_t (*)(uint32_t, rt_sym_model **))
        find_symbol(api->library, "rt_sym_create_with_solver");
    return 1;
}

static inline rt_sym_bytes model_bytes(const char *text) {
    return (rt_sym_bytes){ (const uint8_t *)text, strlen(text) };
}

#endif
