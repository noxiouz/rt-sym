#ifndef RT_SYM_MODEL_H
#define RT_SYM_MODEL_H

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define RT_SYM_ABI_VERSION 1

typedef struct rt_sym_model rt_sym_model;

typedef struct {
    const uint8_t *data;
    size_t length;
} rt_sym_bytes;

enum rt_sym_status {
    RT_SYM_OK = 0,
    RT_SYM_INVALID_ARGUMENT = 1,
    RT_SYM_NOT_FOUND = 2,
    RT_SYM_NUMERICAL_ERROR = 3
};

enum rt_sym_name_kind {
    RT_SYM_SIGNAL = 0,
    RT_SYM_STATE = 1
};

enum rt_sym_solver {
    RT_SYM_SOLVER_EULER = 0,
    RT_SYM_SOLVER_RK4 = 1
};

/* A successful create returns an independent model at time zero. */
uint32_t rt_sym_abi_version(void);
int32_t rt_sym_create(rt_sym_model **out);
int32_t rt_sym_create_with_solver(uint32_t solver, rt_sym_model **out);
void rt_sym_destroy(rt_sym_model *model);
int32_t rt_sym_step(rt_sym_model *model, double step);
int32_t rt_sym_time(const rt_sym_model *model, double *out);

/* Names are immutable UTF-8 byte spans valid while the library is loaded. */
size_t rt_sym_name_count(uint32_t kind);
int32_t rt_sym_name(uint32_t kind, size_t index, size_t *depth, rt_sym_bytes *member);
int32_t rt_sym_name_segment(uint32_t kind, size_t index, size_t segment, rt_sym_bytes *out);
int32_t rt_sym_lookup(uint32_t kind, const rt_sym_bytes *path, size_t depth,
                     rt_sym_bytes member, size_t *out);
int32_t rt_sym_value(const rt_sym_model *model, uint32_t kind, size_t index, double *out);

#ifdef __cplusplus
}
#endif

#endif
