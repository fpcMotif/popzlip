// popzlip's Mac code is scriptc's shim, unchanged. This file adds a queue: the shim's callbacks put events in it and
// Blood takes them out one at a time, so Blood never runs inside a callback and keeps all of its state on its own stack.
#include "../../scriptc/native/shim.m"
#include "program.h"
#include <notify.h>

enum { PZB_TIMER = 10, PZB_CLICK = 11, PZB_SIMULATE = 12, PZB_TASK = 13, PZB_CHANGED = 14 };
enum { PZB_WAITING = 1, PZB_LISTENING = 2 };

typedef struct {
    double kind, x, y, detail;
} pzb_event;

static pzb_event *g_queue = NULL;
static size_t g_head = 0, g_tail = 0, g_cap = 0;

static void pzb_put(double kind, double x, double y, double detail) {
    if (g_head == g_tail) {
        g_head = g_tail = 0;
        // Wakes nextEventMatchingMask, which does not return for timers or the event tap.
        NSEvent *wake = [NSEvent otherEventWithType:NSEventTypeApplicationDefined location:NSZeroPoint modifierFlags:0
                                          timestamp:0 windowNumber:0 context:nil subtype:0 data1:0 data2:0];
        [NSApp postEvent:wake atStart:NO];
    }
    if (g_tail == g_cap) {
        g_cap = g_cap ? g_cap * 2 : 64;
        g_queue = realloc(g_queue, g_cap * sizeof(pzb_event));
        if (!g_queue) abort();
    }
    g_queue[g_tail++] = (pzb_event){kind, x, y, detail};
}

static void pzb_on_event(int32_t kind, double x, double y, int32_t detail, void *ctx) {
    (void)ctx;
    pzb_put(kind, x, y, detail);
}

static void pzb_on_timer(int32_t id, void *ctx) {
    (void)ctx;
    pzb_put(PZB_TIMER, 0, 0, id);
}

static void pzb_on_click(int32_t id, void *ctx) {
    (void)ctx;
    pzb_put(PZB_CLICK, 0, 0, id);
}

static void pzb_on_simulate(int32_t id, void *ctx) {
    (void)ctx;
    pzb_put(PZB_SIMULATE, 0, 0, id);
}

static const char *pzb_channel(const char *name) {
    return [NSString stringWithFormat:@"user.uid.%u.com.fpc.popzlip.blood.%s", getuid(), name].UTF8String;
}

void pzb_tell_changed(void) {
    @autoreleasepool { notify_post(pzb_channel("changed")); }
}

static int g_access = NOTIFY_TOKEN_INVALID;

void pzb_report(int32_t access) {
    @autoreleasepool {
        if (g_access == NOTIFY_TOKEN_INVALID) notify_register_check(pzb_channel("access"), &g_access);
        notify_set_state(g_access, (uint64_t)access);
    }
}

int32_t pzb_reported(void) {
    int token = NOTIFY_TOKEN_INVALID;
    uint64_t access = 0;
    @autoreleasepool {
        if (notify_register_check(pzb_channel("access"), &token) != NOTIFY_STATUS_OK) return 0;
        notify_get_state(token, &access);
        notify_cancel(token);
        notify_post(pzb_channel("ask"));
    }
    return (int32_t)access;
}

static void pzb_start_settings(void (^done)(NSError *)) {
    NSString *program = NSBundle.mainBundle.executablePath.stringByResolvingSymlinksInPath;
    NSString *contents = program.stringByDeletingLastPathComponent.stringByDeletingLastPathComponent;
    NSWorkspaceOpenConfiguration *how = [NSWorkspaceOpenConfiguration configuration];
    NSString *folder = NSProcessInfo.processInfo.environment[@"XDG_CONFIG_HOME"];
    if (folder) how.environment = @{@"XDG_CONFIG_HOME" : folder};
    [NSWorkspace.sharedWorkspace openApplicationAtURL:[NSURL fileURLWithPath:[contents stringByAppendingPathComponent:@"Helpers/PopzlipSettings.app"]]
                                        configuration:how
                                    completionHandler:^(NSRunningApplication *app, NSError *error) { (void)app; done(error); }];
}

bool pzb_open_settings(void) {
    __block bool opened = false;
    dispatch_semaphore_t ended = dispatch_semaphore_create(0);
    @autoreleasepool {
        pzb_start_settings(^(NSError *error) { opened = !error; dispatch_semaphore_signal(ended); });
    }
    return dispatch_semaphore_wait(ended, dispatch_time(DISPATCH_TIME_NOW, 10 * NSEC_PER_SEC)) == 0 && opened;
}

@interface PZBMenuTarget : PZSettingsTarget
@end

@implementation PZBMenuTarget
- (void)statusShowSettings:(id)sender {
    (void)sender;
    pzb_start_settings(^(NSError *error) {
        if (error) dispatch_async(dispatch_get_main_queue(), ^{ pz_settings_show(); });
    });
}
@end

void pzb_status_item(void) {
    static PZSettingsTarget *menu = nil;
    PZSettingsTarget *window = g_settings_target;
    g_settings_target = menu = [[PZBMenuTarget alloc] init];
    pz_status_item_create();
    if (window) g_settings_target = window;
}

void pzb_listen(void) {
    static int changes = NOTIFY_TOKEN_INVALID, asks = NOTIFY_TOKEN_INVALID;
    pz_set_timer_handler(pzb_on_timer, NULL);
    pz_set_click_handler(pzb_on_click, NULL);
    pz_set_simulate_handler(pzb_on_simulate, NULL);
    notify_register_dispatch(pzb_channel("changed"), &changes, dispatch_get_main_queue(), ^(int token) {
        (void)token;
        pzb_put(PZB_CHANGED, 0, 0, 0);
    });
    notify_register_dispatch(pzb_channel("ask"), &asks, dispatch_get_main_queue(), ^(int token) {
        (void)token;
        if (g_access != NOTIFY_TOKEN_INVALID) pzb_report(AXIsProcessTrusted() ? PZB_LISTENING : PZB_WAITING);
    });
}

bool pzb_watch(void) {
    return pz_monitor_start(pzb_on_event, NULL);
}

void *objc_autoreleasePoolPush(void);
void objc_autoreleasePoolPop(void *pool);

void pzb_next_event(double *out) {
    static BOOL launched = NO;
    static void *pool = NULL;
    if (pool) objc_autoreleasePoolPop(pool);
    if (!launched) {
        launched = YES;
        [NSApp finishLaunching];
    }
    while (g_head == g_tail) {
        @autoreleasepool {
            NSEvent *event = [NSApp nextEventMatchingMask:NSEventMaskAny untilDate:NSDate.distantFuture
                                                   inMode:NSDefaultRunLoopMode dequeue:YES];
            if (event) [NSApp sendEvent:event];
            [NSApp updateWindows];
        }
    }
    pool = objc_autoreleasePoolPush();
    pzb_event next = g_queue[g_head++];
    out[0] = next.kind;
    out[1] = next.x;
    out[2] = next.y;
    out[3] = next.detail;
}

// Liquid Glass behind the shim's buttons on macOS 26, and the system's blurred material before it. The glass class is
// looked up by name so that an older SDK can still build this. Call it once, after pz_panel_create.
void pzb_panel_glass(double radius) {
    g_panel_content.layer.backgroundColor = NSColor.clearColor.CGColor;
    NSRect bounds = g_panel_content.bounds;
    Class glass_class = NSClassFromString(@"NSGlassEffectView");
    if (glass_class) {
        NSView *glass = [[glass_class alloc] initWithFrame:bounds];
        [glass setValue:@(radius) forKey:@"cornerRadius"];
        g_panel.contentView = glass;
        [glass setValue:g_panel_content forKey:@"contentView"];
        return;
    }
    NSVisualEffectView *blur = [[NSVisualEffectView alloc] initWithFrame:bounds];
    blur.material = NSVisualEffectMaterialPopover;
    blur.blendingMode = NSVisualEffectBlendingModeBehindWindow;
    blur.state = NSVisualEffectStateActive;
    blur.wantsLayer = YES;
    blur.layer.cornerRadius = radius;
    blur.layer.masksToBounds = YES;
    g_panel.contentView = blur;
    [blur addSubview:g_panel_content];
}

void pzb_panel_look(bool dark, double r, double g, double b, double a) {
    g_panel.appearance = [NSAppearance appearanceNamed:dark ? NSAppearanceNameDarkAqua : NSAppearanceNameAqua];
    g_panel_content.layer.backgroundColor = [NSColor colorWithSRGBRed:r green:g blue:b alpha:a].CGColor;
}

static void task_ended(int32_t id, int status) {
    dispatch_async(dispatch_get_main_queue(), ^{ pzb_put(PZB_TASK, status, 0, id); });
}

// The bundle identifier and the name of the app in front, with a line break between them.
int32_t pzb_front_app(uint8_t *out, size_t cap) {
    @autoreleasepool {
        NSRunningApplication *app = NSWorkspace.sharedWorkspace.frontmostApplication;
        return pz_copy_out([NSString stringWithFormat:@"%@\n%@", app.bundleIdentifier ?: @"", app.localizedName ?: @""], out, cap);
    }
}

// Where a pattern first matches, in bytes: 1 for a match, 0 for none, -1 for a pattern that is not valid. PopClip's
// patterns are ICU ones, which is what NSRegularExpression reads.
int32_t pzb_find(const uint8_t *pattern, size_t pattern_len, const uint8_t *text, size_t text_len, double *out) {
    @autoreleasepool {
        NSRegularExpression *re = [NSRegularExpression regularExpressionWithPattern:pz_string(pattern, pattern_len) options:0 error:nil];
        if (!re) return -1;
        NSString *string = pz_string(text, text_len);
        NSRange found = [re rangeOfFirstMatchInString:string options:0 range:NSMakeRange(0, string.length)];
        if (found.location == NSNotFound) return 0;
        out[0] = [[string substringToIndex:found.location] lengthOfBytesUsingEncoding:NSUTF8StringEncoding];
        out[1] = out[0] + [[string substringWithRange:found] lengthOfBytesUsingEncoding:NSUTF8StringEncoding];
        return 1;
    }
}

void pzb_press(int32_t key, int32_t flags) {
    CGEventSourceRef source = CGEventSourceCreate(kCGEventSourceStatePrivate);
    for (int down = 1; down >= 0; down--) {
        CGEventRef event = CGEventCreateKeyboardEvent(source, (CGKeyCode)key, down);
        CGEventSetFlags(event, (CGEventFlags)flags);
        CGEventPost(kCGHIDEventTap, event);
        CFRelease(event);
    }
    if (source) CFRelease(source);
}

bool pzb_service(const uint8_t *name, size_t name_len, const uint8_t *text, size_t text_len) {
    @autoreleasepool {
        NSPasteboard *board = [NSPasteboard pasteboardWithUniqueName];
        [board setString:pz_string(text, text_len) forType:NSPasteboardTypeString];
        BOOL ok = NSPerformService(pz_string(name, name_len), board);
        [board releaseGlobally];
        return ok;
    }
}
