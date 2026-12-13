#ifndef RT_SYM_NATIVE_CONTROL_H
#define RT_SYM_NATIVE_CONTROL_H

#include "native_observation.h"

typedef struct rt_sym_control rt_sym_control;

typedef int32_t (*rt_sym_control_step)(void *context);

/* The owner calls these functions itself. The control adapter owns the socket
 * and borrows the observation handle. Close control before detaching the feed. */
rt_sym_control *rt_sym_control_open(int fd, rt_sym_observation *feed);
void rt_sym_control_service(rt_sym_control *control, rt_sym_control_step step, void *context);
void rt_sym_control_grant(rt_sym_control *control);
void rt_sym_control_revoke(rt_sym_control *control);
void rt_sym_control_resume(rt_sym_control *control);
int rt_sym_control_paused(const rt_sym_control *control);
void rt_sym_control_close(rt_sym_control *control);

#endif
