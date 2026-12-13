#ifndef RT_SYM_NATIVE_OBSERVATION_H
#define RT_SYM_NATIVE_OBSERVATION_H

#include "rt_sym_model.h"

typedef struct {
    int32_t (*time)(const rt_sym_model *, double *);
    size_t (*name_count)(uint32_t);
    int32_t (*name)(uint32_t, size_t, size_t *, rt_sym_bytes *);
    int32_t (*name_segment)(uint32_t, size_t, size_t, rt_sym_bytes *);
    int32_t (*value)(const rt_sym_model *, uint32_t, size_t, double *);
} rt_sym_observation_api;

typedef struct rt_sym_observation rt_sym_observation;

/* Call all three functions on the handle's owner thread. The adapter always
 * consumes the writable pipe fd. A successful attachment captures index 0. */
rt_sym_observation *rt_sym_observe_attach(int fd, const rt_sym_observation_api *api,
                                        const rt_sym_model *model);

/* Call once after each successful step on the same handle. Returns 1 if queued,
 * 0 if published to the latest mailbox only, or -1 if capture failed. */
int rt_sym_observe_capture(rt_sym_observation *feed, const rt_sym_model *model);

/* Read the current accepted boundary with the latest capture's wire index.
 * Used by the same owner to prepare an independent control receipt. */
size_t rt_sym_observe_row_size(const rt_sym_observation *feed);
int rt_sym_observe_boundary(const rt_sym_observation *feed, uint8_t *row, size_t size);

/* Close the feed after a bounded best-effort flush. */
void rt_sym_observe_detach(rt_sym_observation *feed);

#endif
