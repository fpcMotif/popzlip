// A pretend Mac for tests on Linux. It reads a script of events from $POPZLIP_FAKE and logs each call to stderr.
// Script lines: down X Y | drag | up X Y CLICKS | scroll | key CODE | click N | simulate | wait MS | front PID |
// app ID | tasks (waits for programs to end) | ax TEXT | copy TEXT | clip TEXT | grant | access (logs what the app
// reported) | changed | save FILE TEXT (in the settings folder). Time moves only on "wait" and on a sleep.
#define _GNU_SOURCE
#define PCRE2_CODE_UNIT_WIDTH 8
#include <pcre2.h>
#include "program.h"
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

typedef struct { double at; int32_t id; } timer;
static double g_now = 0, g_until = 0, g_queue[64];
static timer g_timers[256];
static size_t g_timer_count = 0, g_head = 0, g_tail = 0;
static FILE *g_script = NULL;
static char *g_clip = NULL, *g_saved = NULL;
static char g_ax[4096], g_copy[4096], g_face[8192] = "";
static int32_t g_changes = 1, g_front = 77, g_buttons = 0, g_access = 0, g_looks = 0;
static char g_app[256] = "com.example.app";
static pthread_mutex_t g_lock = PTHREAD_MUTEX_INITIALIZER;
static bool g_trusted = false, g_visible = false;

#define LOG(...) (fprintf(stderr, "mac: "), fprintf(stderr, __VA_ARGS__), fputc('\n', stderr))

static void set_clip(const char *text, size_t len) {
    free(g_clip);
    g_clip = malloc(len + 1);
    memcpy(g_clip, text, len);
    g_clip[len] = 0;
    g_changes++;
}

static int32_t copy_out(const char *text, uint8_t *out, size_t cap) {
    size_t len = text ? strlen(text) : 0;
    if (len > cap) return -(int32_t)len;
    if (len) memcpy(out, text, len);
    return (int32_t)len;
}

void pz_app_init(void) {
    const char *path = getenv("POPZLIP_FAKE"), *clip = getenv("POPZLIP_FAKE_CLIP");
    if (path) g_script = fopen(path, "r");
    if (clip) set_clip(clip, strlen(clip));
}
void pzb_listen(void) {}
bool pzb_watch(void) { LOG("watch"); return true; }
void pzb_status_item(void) {}
void pz_settings_show(void) { LOG("settings"); }
bool pzb_open_settings(void) { LOG("open settings"); return getenv("POPZLIP_FAKE") != NULL; }
bool pz_open_accessibility_settings(void) { return true; }
bool pz_is_trusted(void) { return g_trusted; }
void pz_schedule(double ms, int32_t id) {
    if (g_timer_count == 256) abort();
    g_timers[g_timer_count++] = (timer){g_now + ms, id};
}
void pz_sleep_ms(double ms) { g_now += ms; }
double pz_rss_bytes(void) { return 0; }
double pz_now_ms(void) { return g_now; }
int32_t pz_frontmost_pid(void) { return g_front; }
int32_t pz_self_pid(void) { return 1; }
int32_t pz_ax_selected_text(int32_t pid, uint8_t *out, size_t cap) { (void)pid; return copy_out(g_ax, out, cap); }
int32_t pz_press_copy_menu(int32_t pid) {
    (void)pid;
    LOG("press copy");
    if (!g_copy[0]) return 0;
    free(g_saved);
    g_saved = strdup(g_clip ? g_clip : "");
    set_clip(g_copy, strlen(g_copy));
    return 1;
}
int32_t pz_pb_change_count(void) { return g_changes; }
int32_t pz_pb_read(uint8_t *out, size_t cap) { return copy_out(g_clip, out, cap); }
void pz_pb_write(const uint8_t *text, size_t len) { set_clip((const char *)text, len); LOG("clipboard = %s", g_clip); }
bool pz_pb_restore_if_unchanged(int32_t seen) {
    if (!g_saved || g_changes != seen) return false;
    set_clip(g_saved, strlen(g_saved));
    LOG("clipboard restored = %s", g_clip);
    return true;
}
bool pz_open_url(const uint8_t *text, size_t len) { LOG("open %.*s", (int)len, (const char *)text); return true; }
bool pz_run_applescript(const uint8_t *text, size_t len) { LOG("applescript %.*s", (int)len, (const char *)text); return true; }
bool pz_run_shell(const uint8_t *text, size_t len) { LOG("shell %.*s", (int)len, (const char *)text); return true; }
double pz_screen_width(void) { return 1728; }
double pz_screen_height(void) { return 1117; }
double pz_menu_bar_height(void) { return 32; }
double pz_text_width(const uint8_t *text, size_t len, double size, bool bold) { (void)text; (void)size; (void)bold; return 8.0 * (double)len; }
void pz_panel_create(double r, double a, double b, double c, double d) { (void)r; (void)a; (void)b; (void)c; (void)d; }
void pz_panel_set_label_color(double r, double g, double b, double a) { (void)r; (void)g; (void)b; (void)a; }
void pzb_panel_glass(double radius) { (void)radius; }
void pzb_panel_look(bool dark, double r, double g, double b, double a) { if (g_looks++) LOG("look %s tint %g %g %g %g", dark ? "dark" : "light", r, g, b, a); }
void pzb_report(int32_t access) { g_access = access; }
int32_t pzb_reported(void) { return g_access; }
void pzb_tell_changed(void) { LOG("tell changed"); }
void pz_panel_clear(void) { g_buttons = 0; g_face[0] = 0; }
void pz_panel_add_button(int32_t id, const uint8_t *text, size_t len, double x, double y, double w, double h, double size) {
    (void)y; (void)h; (void)size;
    g_buttons++;
    size_t used = strlen(g_face);
    snprintf(g_face + used, sizeof g_face - used, "mac: button %d %.*s x=%g w=%g\n", id, (int)len, (const char *)text, x, w);
}
void pz_panel_add_separator(double x, double y, double h, double r, double g, double b, double a) { (void)x; (void)y; (void)h; (void)r; (void)g; (void)b; (void)a; }
void pz_panel_set_frame(double x, double y, double w, double h) { LOG("frame %g %g %g %g", x, y, w, h); }
void pz_panel_show(void) { g_visible = true; fputs(g_face, stderr); LOG("show"); }
void pz_panel_hide(void) { if (g_visible) LOG("hide"); g_visible = false; }

static void put(double kind, double x, double y, double detail) {
    if (g_tail == 64) abort();
    g_queue[g_tail++] = kind; g_queue[g_tail++] = x; g_queue[g_tail++] = y; g_queue[g_tail++] = detail;
}
bool pz_panel_press(int32_t id) {
    if (id >= g_buttons) return false;
    put(11, 0, 0, id);
    return true;
}

static void task_ended(int32_t id, int status) {
    pthread_mutex_lock(&g_lock);
    put(13, status, 0, id);
    pthread_mutex_unlock(&g_lock);
}
int32_t pzb_front_app(uint8_t *out, size_t cap) {
    char text[300];
    snprintf(text, sizeof text, "%s\nExample", g_app);
    return copy_out(text, out, cap);
}
int32_t pzb_find(const uint8_t *pattern, size_t pattern_len, const uint8_t *text, size_t text_len, double *out) {
    int error = 0;
    PCRE2_SIZE at = 0;
    pcre2_code *re = pcre2_compile(pattern, pattern_len, PCRE2_UTF | PCRE2_UCP, &error, &at, NULL);
    if (!re) return -1;
    pcre2_match_data *m = pcre2_match_data_create_from_pattern(re, NULL);
    int n = pcre2_match(re, text, text_len, 0, 0, m, NULL);
    if (n > 0) { out[0] = (double)pcre2_get_ovector_pointer(m)[0]; out[1] = (double)pcre2_get_ovector_pointer(m)[1]; }
    pcre2_match_data_free(m);
    pcre2_code_free(re);
    return n > 0;
}
void pzb_press(int32_t key, int32_t flags) { LOG("press key %d flags %x", key, (unsigned)flags); }
bool pzb_service(const uint8_t *name, size_t name_len, const uint8_t *text, size_t text_len) {
    LOG("service %.*s: %.*s", (int)name_len, (const char *)name, (int)text_len, (const char *)text);
    return true;
}

static bool fire_timer(void) {
    size_t best = g_timer_count;
    for (size_t i = 0; i < g_timer_count; i++)
        if (g_timers[i].at <= g_until && (best == g_timer_count || g_timers[i].at < g_timers[best].at)) best = i;
    if (best == g_timer_count) return false;
    if (g_timers[best].at > g_now) g_now = g_timers[best].at;
    put(10, 0, 0, g_timers[best].id);
    for (size_t i = best + 1; i < g_timer_count; i++) g_timers[i - 1] = g_timers[i];
    g_timer_count--;
    return true;
}

static void save_file(const char *name, const char *text) {
    char path[4096];
    snprintf(path, sizeof path, "%s/popzlip/%s", getenv("XDG_CONFIG_HOME"), name);
    FILE *file = fopen(path, "w");
    if (!file) abort();
    fputs(text, file);
    fclose(file);
}

static void read_line(char *line) {
    double x = 0, y = 0;
    int n = 0;
    char *rest = NULL;
    line[strcspn(line, "\n")] = 0;
    if (sscanf(line, "down %lf %lf", &x, &y) == 2) put(1, x, y, 0);
    else if (!strcmp(line, "drag")) put(2, 0, 0, 0);
    else if (sscanf(line, "up %lf %lf %d", &x, &y, &n) == 3) put(3, x, y, n);
    else if (!strcmp(line, "scroll")) put(4, 0, 0, 0);
    else if (sscanf(line, "key %d", &n) == 1) put(5, 0, 0, n);
    else if (sscanf(line, "click %d", &n) == 1) put(11, 0, 0, n);
    else if (!strcmp(line, "simulate")) put(12, 0, 0, 0);
    else if (sscanf(line, "wait %lf", &x) == 1) g_until = g_now + x;
    else if (sscanf(line, "front %d", &n) == 1) g_front = n;
    else if (!strncmp(line, "ax ", 3)) snprintf(g_ax, sizeof g_ax, "%s", line + 3);
    else if (!strncmp(line, "copy ", 5)) { g_ax[0] = 0; snprintf(g_copy, sizeof g_copy, "%s", line + 5); }
    else if (!strncmp(line, "clip ", 5)) set_clip(line + 5, strlen(line + 5));
    else if (!strncmp(line, "app ", 4)) snprintf(g_app, sizeof g_app, "%s", line + 4);
    else if (!strcmp(line, "tasks")) for (pzb_job *t = g_tasks; t; t = t->next) { pthread_t th = t->thread; pthread_join(th, NULL); t->thread = 0; }
    else if (!strcmp(line, "grant")) g_trusted = true;
    else if (!strcmp(line, "access")) LOG("access %d", g_access);
    else if (!strcmp(line, "changed")) put(14, 0, 0, 0);
    else if (!strncmp(line, "save ", 5) && (rest = strchr(line + 5, ' '))) { *rest = 0; save_file(line + 5, rest + 1); }
    else if (line[0]) { fprintf(stderr, "bad script line: %s\n", line); abort(); }
}

void pzb_next_event(double *out) {
    char line[8192];
    while (g_head == g_tail) {
        g_head = g_tail = 0;
        if (fire_timer()) continue;
        if (g_until > g_now) g_now = g_until;
        if (!g_script || !fgets(line, sizeof line, g_script)) {
            memset(out, 0, 4 * sizeof *out);
            return;
        }
        read_line(line);
    }
    memcpy(out, g_queue + g_head, 4 * sizeof *out);
    g_head += 4;
}
