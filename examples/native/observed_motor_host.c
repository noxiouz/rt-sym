#define _POSIX_C_SOURCE 200809L
#include "load_model.h"
#include "native_control.h"
#include "native_observation.h"
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <poll.h>
#include <signal.h>
#include <spawn.h>
#include <stdlib.h>
#include <sys/socket.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

extern char **environ;

typedef struct {
    const model_api *api;
    rt_sym_model *model;
    rt_sym_observation *feed;
    unsigned boundary;
} motor;

static int32_t step_motor(void *context) {
    motor *host = context;
    int32_t result = host->api->step(host->model, 1.0 / 1024.0);
    if (result == RT_SYM_OK) {
        ++host->boundary;
        if (host->feed) (void)rt_sym_observe_capture(host->feed, host->model);
    }
    return result;
}

static int advance(motor *host) {
    const int32_t status = step_motor(host);
    if (status != RT_SYM_OK) fprintf(stderr, "Motor step failed with status %d\n", (int)status);
    return status == RT_SYM_OK;
}

static int number(const char *text, unsigned min, unsigned max, unsigned *out) {
    char *end;
    errno = 0;
    const unsigned long parsed = strtoul(text, &end, 10);
    if (end == text || *end || errno || parsed < min || parsed > max) return 0;
    *out = (unsigned)parsed;
    return 1;
}

static int cloexec(int fd) {
    return fcntl(fd, F_SETFD, FD_CLOEXEC) == 0;
}

static pid_t spawn_companion(const char *path, int allow, int *output, int *commands) {
    int telemetry[2], control[2] = { -1, -1 };
    if (pipe(telemetry) != 0) return -1;
    pid_t child = -1;
    if (!cloexec(telemetry[0]) || !cloexec(telemetry[1]) ||
        (allow && (socketpair(AF_UNIX, SOCK_STREAM, 0, control) != 0 ||
                   !cloexec(control[0]) || !cloexec(control[1])))) goto cleanup;

    posix_spawn_file_actions_t files;
    if (posix_spawn_file_actions_init(&files) != 0) goto cleanup;
    char *arguments[] = { (char *)path, allow ? "--control-fd" : NULL, "3", NULL };
    if (posix_spawn_file_actions_adddup2(&files, telemetry[0], STDIN_FILENO) == 0 &&
        (!allow || posix_spawn_file_actions_adddup2(&files, control[1], 3) == 0)) {
        if (posix_spawn(&child, path, &files, NULL, arguments, environ) != 0) child = -1;
    }
    posix_spawn_file_actions_destroy(&files);

cleanup:
    close(telemetry[0]);
    if (control[1] >= 0) close(control[1]);
    if (child < 0) {
        close(telemetry[1]);
        if (control[0] >= 0) close(control[0]);
    } else {
        *output = telemetry[1];
        *commands = control[0];
    }
    return child;
}

static void local_command(const char *line, rt_sym_control *control, int *running, int *quit) {
    if (strcmp(line, "run") == 0) {
        rt_sym_control_resume(control);
        *running = 1;
        fprintf(stderr, "Local run. Browser control relinquished.\n");
    } else if (control && strcmp(line, "grant") == 0) {
        rt_sym_control_grant(control);
    } else if (control && strcmp(line, "revoke") == 0) {
        rt_sym_control_revoke(control);
    } else if (strcmp(line, "quit") == 0) {
        *quit = 1;
    } else {
        fprintf(stderr, "Local commands: %s.\n", control ? "run, grant, revoke, quit" : "run, quit");
    }
}

static void loop(motor *host, rt_sym_control *control) {
    char input[64];
    size_t length = 0;
    int running = 0, quit = 0, too_long = 0;
    const unsigned end = host->boundary < 3072 ? 3072 : host->boundary;
    fprintf(stderr, "Host checkpoint %u. Local commands: %s.\n", host->boundary,
            control ? "run, grant, revoke, quit" : "run, quit");
    while (!quit) {
        struct pollfd input_ready = { .fd = STDIN_FILENO, .events = POLLIN };
        (void)poll(&input_ready, 1, 1);
        char buffer[64];
        ssize_t count = 0;
        // Check local input again before dispatching a pending browser
        // request. A wait can resume with a stale result after suspension.
        if (poll(&input_ready, 1, 0) > 0) {
            count = read(STDIN_FILENO, buffer, sizeof buffer);
            if (count <= 0) break;
        }
        for (ssize_t i = 0; i < count && !quit; ++i) {
            if (buffer[i] == '\n') {
                input[length] = '\0';
                if (!too_long) local_command(input, control, &running, &quit);
                length = 0;
                too_long = 0;
            } else if (length + 1 < sizeof input) {
                input[length++] = buffer[i];
            } else {
                too_long = 1;
            }
        }
        if (quit) break;
        rt_sym_control_service(control, step_motor, host);
        if (running && !rt_sym_control_paused(control)) {
            if (host->boundary >= end || !advance(host)) {
                running = 0;
                fprintf(stderr, "Local host held at boundary %u.\n", host->boundary);
            }
        }
    }
}

int main(int argc, char **argv) {
    unsigned descriptor = 0, checkpoint = 384;
    int inherited = argc == 5 && strcmp(argv[3], "--observe-fd") == 0 &&
        number(argv[4], 3, INT_MAX, &descriptor);
    int spawned = argc >= 5 && strcmp(argv[3], "--observe-with") == 0;
    int allow = 0;
    for (int index = 5; spawned && index < argc; ++index) {
        if (strcmp(argv[index], "--allow-control") == 0) {
            allow = 1;
        } else if (strcmp(argv[index], "--at-step") == 0 && index + 1 < argc &&
                   number(argv[index + 1], 0, 3072, &checkpoint)) {
            ++index;
        } else {
            spawned = 0;
        }
    }
    if ((!inherited && !spawned) || (strcmp(argv[2], "euler") != 0 && strcmp(argv[2], "rk4") != 0)) {
        fprintf(stderr, "usage: observed_motor_host LIBRARY euler|rk4 --observe-fd FD\n");
        fprintf(stderr, "       observed_motor_host LIBRARY euler|rk4 --observe-with PATH [--allow-control] [--at-step INDEX]\n");
        return 2;
    }

    model_api api;
    if (!load_model_library(&api, argv[1])) return 1;
    uint32_t solver = strcmp(argv[2], "rk4") == 0 ? RT_SYM_SOLVER_RK4 : RT_SYM_SOLVER_EULER;
    motor host = { .api = &api };
    if (!api.create_with_solver || api.create_with_solver(solver, &host.model) != RT_SYM_OK) {
        fprintf(stderr, "Could not start motor with the requested solver\n");
        close_library(api.library);
        return 1;
    }

    int result = 1;
    pid_t child = -1;
    while (host.boundary < checkpoint) {
        if (!advance(&host)) goto done;
    }
    int fd = (int)descriptor, commands = -1;
    if (spawned) {
        child = spawn_companion(argv[4], allow, &fd, &commands);
        if (child < 0) {
            fprintf(stderr, "Could not start the observation companion.\n");
            goto done;
        }
    }
    const rt_sym_observation_api reads = { api.time, api.name_count, api.name, api.name_segment,
                                          api.value };
    host.feed = rt_sym_observe_attach(fd, &reads, host.model);
    if (!host.feed) fprintf(stderr, "Could not attach the observer. The local motor can still run.\n");

    if (spawned) {
        rt_sym_control *control = commands < 0 ? NULL : rt_sym_control_open(commands, host.feed);
        if (allow && !control) fprintf(stderr, "Could not attach the control channel.\n");
        rt_sym_control_grant(control);
        loop(&host, control);
        rt_sym_control_close(control);
    } else {
        char line[128];
        fprintf(stderr, "Host at step 384 (0.375 s). Press Enter here to advance to 3 s.\n");
        if (fgets(line, sizeof line, stdin)) {
            while (host.boundary < 3072) {
                if (!advance(&host)) goto done;
                struct timespec delay = { .tv_nsec = 1000000 };
                nanosleep(&delay, NULL);
            }
            fprintf(stderr, "Host at step 3072 (3 s). Press Enter here to stop.\n");
            (void)fgets(line, sizeof line, stdin);
        }
    }
    result = 0;

done:
    rt_sym_observe_detach(host.feed);
    api.destroy(host.model);
    close_library(api.library);
    if (child > 0) {
        // The foreground interrupt now stops the companion and lets this
        // example reap it. All owner resources have already been released.
        (void)signal(SIGINT, SIG_IGN);
        fprintf(stderr, "Host stopped. Press Ctrl-C to close the companion.\n");
        while (waitpid(child, NULL, 0) < 0 && errno == EINTR) {}
    }
    return result;
}
