#pragma once

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef enum PopClipTransformKind {
    POPCLIP_TRANSFORM_UPPER = 0,
    POPCLIP_TRANSFORM_LOWER = 1,
    POPCLIP_TRANSFORM_TITLE = 2,
    POPCLIP_TRANSFORM_MD_BOLD = 3,
    POPCLIP_TRANSFORM_MD_ITALIC = 4,
    POPCLIP_TRANSFORM_MD_CODE = 5
} PopClipTransformKind;

void popclip_init(void);
int popclip_analyze_selection(const char *text);
size_t popclip_get_engine_allocated_bytes(void);
const char *popclip_get_action_id(int index);
const char *popclip_get_action_label(int index);
int popclip_get_action_kind(int index);
const char *popclip_get_action_payload(int index);
void popclip_calculate_placement(double sel_x, double sel_y, double sel_w, double sel_h,
                                 double screen_w, double screen_h,
                                 double *out_x, double *out_y, int *out_arrow_below);
int popclip_evaluate_math(const char *expr, double *out_val);
int popclip_is_url(const char *text);
int popclip_is_email(const char *text);
int popclip_transform_text(const char *text, PopClipTransformKind transform_kind, char *out_buf, int max_len);
uint64_t popclip_get_memory_rss_bytes(void);
double popclip_get_memory_rss_mb(void);
int popclip_parse_yaml(const char *yaml, char *out_name, int max_len);
int popclip_append_clipboard_text(const char *current, const char *text, char *out_buf, int max_len);
int popclip_config_get(const char *key, char *out_buf, int max_len);
int popclip_config_set(const char *key, const char *val);

#ifdef __cplusplus
}
#endif
