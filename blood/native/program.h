// Runs a program for an extension without stopping the app: a thread feeds it, reads what it prints, and waits for it.
// Both the Mac and the pretend one use this. Lists arrive as text with a zero byte after each item.
#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <pthread.h>
#include <signal.h>
#include <spawn.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <sys/wait.h>
#include <unistd.h>

extern char **environ;

typedef struct pzb_job {
    int32_t id;
    pid_t pid;
    int in, out;
    char *input, *output;
    size_t input_len, output_len;
    pthread_t thread;
    struct pzb_job *next;
} pzb_job;

static pzb_job *g_tasks = NULL;
static int32_t g_task_id = 0;

static void task_ended(int32_t id, int status); // Called on the task's thread.

static char **task_list(const uint8_t *bytes, size_t len, char **more, char **store) {
    size_t n = 0, extra = 0;
    for (size_t i = 0; i < len; i++) n += bytes[i] == 0;
    while (more && more[extra]) extra++;
    char **list = calloc(n + extra + 1, sizeof *list), *copy = malloc(len + 1);
    if (!list || !copy) abort();
    memcpy(copy, bytes, len);
    copy[len] = 0;
    size_t at = 0;
    for (size_t i = 0; i < n; i++) {
        list[i] = copy + at;
        at += strlen(copy + at) + 1;
    }
    for (size_t i = 0; i < extra; i++) list[n + i] = more[i];
    *store = copy;
    return list;
}

static void *task_run(void *arg) {
    pzb_job *t = arg;
    size_t sent = 0, cap = 0;
    if (t->input_len == 0) { close(t->in); t->in = -1; }
    while (true) {
        struct pollfd fds[2] = {{.fd = t->out, .events = POLLIN}, {.fd = t->in, .events = POLLOUT}};
        if (poll(fds, 2, -1) < 0) { if (errno == EINTR) continue; break; }
        if (t->in >= 0 && fds[1].revents) {
            ssize_t n = write(t->in, t->input + sent, t->input_len - sent);
            if (n > 0) sent += (size_t)n;
            if ((n < 0 && errno != EAGAIN && errno != EINTR) || sent == t->input_len) { close(t->in); t->in = -1; }
        }
        if (fds[0].revents) {
            if (cap - t->output_len < 4096) {
                cap = cap ? cap * 2 : 16384;
                t->output = realloc(t->output, cap);
                if (!t->output) abort();
            }
            ssize_t n = read(t->out, t->output + t->output_len, cap - t->output_len);
            if (n == 0 || (n < 0 && errno != EAGAIN && errno != EINTR)) break;
            if (n > 0) t->output_len += (size_t)n;
        }
    }
    if (t->in >= 0) close(t->in);
    close(t->out);
    int status = 0;
    while (waitpid(t->pid, &status, 0) < 0 && errno == EINTR) {}
    task_ended(t->id, WIFEXITED(status) ? WEXITSTATUS(status) : 128);
    return NULL;
}

// Returns the task's number, or 0 when the program could not be started.
int32_t pzb_task_start(const uint8_t *words, size_t words_len, const uint8_t *env, size_t env_len, const uint8_t *input,
                       size_t input_len, const uint8_t *folder, size_t folder_len) {
    int in[2] = {-1, -1}, out[2] = {-1, -1};
    if (pipe(in) || pipe(out)) {
        if (in[0] >= 0) { close(in[0]); close(in[1]); }
        return 0;
    }
    for (int i = 0; i < 2; i++) { fcntl(in[i], F_SETFD, FD_CLOEXEC); fcntl(out[i], F_SETFD, FD_CLOEXEC); }
    fcntl(in[1], F_SETFL, O_NONBLOCK);
    signal(SIGPIPE, SIG_IGN); // A program may stop reading early.
    char *words_store, *env_store, *cwd = strndup((const char *)folder, folder_len);
    char **argv = task_list(words, words_len, NULL, &words_store), **envp = task_list(env, env_len, environ, &env_store);
    posix_spawn_file_actions_t files;
    posix_spawnattr_t attr;
    posix_spawn_file_actions_init(&files);
    posix_spawnattr_init(&attr);
    posix_spawn_file_actions_adddup2(&files, in[0], 0);
    posix_spawn_file_actions_adddup2(&files, out[1], 1);
    if (cwd[0]) posix_spawn_file_actions_addchdir_np(&files, cwd);
    sigset_t defaults;
    sigemptyset(&defaults);
    sigaddset(&defaults, SIGPIPE);
    posix_spawnattr_setsigdefault(&attr, &defaults);
    posix_spawnattr_setflags(&attr, POSIX_SPAWN_SETSIGDEF);
    pid_t pid = 0;
    int failed = argv[0] ? posix_spawn(&pid, argv[0], &files, &attr, argv, envp) : ENOENT;
    posix_spawn_file_actions_destroy(&files);
    posix_spawnattr_destroy(&attr);
    free(argv); free(envp); free(words_store); free(env_store); free(cwd);
    close(in[0]); close(out[1]);
    if (failed) { close(in[1]); close(out[0]); return 0; }
    pzb_job *t = calloc(1, sizeof *t);
    if (!t) abort();
    *t = (pzb_job){.id = ++g_task_id, .pid = pid, .in = in[1], .out = out[0], .input = malloc(input_len + 1), .input_len = input_len, .next = g_tasks};
    memcpy(t->input, input, input_len);
    g_tasks = t;
    if (pthread_create(&t->thread, NULL, task_run, t)) abort();
    return t->id;
}

// Copies what an ended task printed and forgets it. With too little room it returns minus the size and keeps the task.
int32_t pzb_task_output(int32_t id, uint8_t *out, size_t cap) {
    for (pzb_job **at = &g_tasks; *at; at = &(*at)->next) {
        pzb_job *t = *at;
        if (t->id != id) continue;
        if (t->thread) pthread_join(t->thread, NULL);
        int32_t len = (int32_t)t->output_len;
        if (t->output_len > cap) return -len;
        if (len) memcpy(out, t->output, t->output_len);
        *at = t->next;
        free(t->input); free(t->output); free(t);
        return len;
    }
    return 0;
}
