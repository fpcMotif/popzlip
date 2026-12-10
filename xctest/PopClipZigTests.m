#import <XCTest/XCTest.h>
#import <Foundation/Foundation.h>
#include "../src/c_api.h"

@interface PopClipZigTests : XCTestCase
@end

@implementation PopClipZigTests

- (void)setUp {
    [super setUp];
    popclip_init();
}

- (void)testEngineInitialization {
    popclip_init();
    int count = popclip_analyze_selection("");
    XCTAssertEqual(count, 0, @"Empty selection should yield 0 selection actions");
}

- (void)testUrlSelectionDetectionAndAction {
    const char *urlStr = "https://github.com/justrach/nanoui";
    XCTAssertEqual(popclip_is_url(urlStr), 1, @"URL detection should return true for https url");

    int count = popclip_analyze_selection(urlStr);
    XCTAssertTrue(count > 0, @"Selection should generate actions");

    BOOL foundUrlAction = NO;
    for (int i = 0; i < count; i++) {
        const char *label = popclip_get_action_label(i);
        const char *actId = popclip_get_action_id(i);
        if (strcmp(actId, "open_url") == 0) {
            foundUrlAction = YES;
            XCTAssertEqualObjects([NSString stringWithUTF8String:label], @"Open Link");
            const char *payload = popclip_get_action_payload(i);
            XCTAssertEqualObjects([NSString stringWithUTF8String:payload], [NSString stringWithUTF8String:urlStr]);
        }
    }
    XCTAssertTrue(foundUrlAction, @"'Open Link' action must be present for URLs");
}

- (void)testEmailSelectionDetectionAndAction {
    const char *emailStr = "support@pilotmoon.com";
    XCTAssertEqual(popclip_is_email(emailStr), 1, @"Email detection should return true for email");

    int count = popclip_analyze_selection(emailStr);
    BOOL foundEmailAction = NO;
    for (int i = 0; i < count; i++) {
        const char *actId = popclip_get_action_id(i);
        if (strcmp(actId, "email") == 0) {
            foundEmailAction = YES;
            const char *label = popclip_get_action_label(i);
            XCTAssertEqualObjects([NSString stringWithUTF8String:label], @"Email");
        }
    }
    XCTAssertTrue(foundEmailAction, @"'Email' action must be present for email addresses");
}

- (void)testMathExpressionEvaluation {
    double result = 0;
    int success = popclip_evaluate_math("(25 * 4) + 18", &result);
    XCTAssertEqual(success, 1, @"Math evaluation should succeed for (25 * 4) + 18");
    XCTAssertEqualWithAccuracy(result, 118.0, 0.001);

    int count = popclip_analyze_selection("12 * 8");
    BOOL foundCalcAction = NO;
    for (int i = 0; i < count; i++) {
        const char *actId = popclip_get_action_id(i);
        if (strcmp(actId, "calculate") == 0) {
            foundCalcAction = YES;
            const char *label = popclip_get_action_label(i);
            XCTAssertEqualObjects([NSString stringWithUTF8String:label], @"= 96");
        }
    }
    XCTAssertTrue(foundCalcAction, @"Calculate action '= 96' must be present");
}

- (void)testCaseTransformations {
    char buf[128];
    int len = popclip_transform_text("hello world", POPCLIP_TRANSFORM_UPPER, buf, sizeof(buf));
    XCTAssertTrue(len > 0);
    XCTAssertEqualObjects([NSString stringWithUTF8String:buf], @"HELLO WORLD");

    len = popclip_transform_text("HELLO WORLD", POPCLIP_TRANSFORM_LOWER, buf, sizeof(buf));
    XCTAssertTrue(len > 0);
    XCTAssertEqualObjects([NSString stringWithUTF8String:buf], @"hello world");

    len = popclip_transform_text("hello world from zig", POPCLIP_TRANSFORM_TITLE, buf, sizeof(buf));
    XCTAssertTrue(len > 0);
    XCTAssertEqualObjects([NSString stringWithUTF8String:buf], @"Hello World From Zig");
}

- (void)testMarkdownFormatting {
    char buf[128];
    int len = popclip_transform_text("important", POPCLIP_TRANSFORM_MD_BOLD, buf, sizeof(buf));
    XCTAssertTrue(len > 0);
    XCTAssertEqualObjects([NSString stringWithUTF8String:buf], @"**important**");

    len = popclip_transform_text("slanted", POPCLIP_TRANSFORM_MD_ITALIC, buf, sizeof(buf));
    XCTAssertTrue(len > 0);
    XCTAssertEqualObjects([NSString stringWithUTF8String:buf], @"*slanted*");

    len = popclip_transform_text("console.log", POPCLIP_TRANSFORM_MD_CODE, buf, sizeof(buf));
    XCTAssertTrue(len > 0);
    XCTAssertEqualObjects([NSString stringWithUTF8String:buf], @"`console.log`");
}

- (void)testPlacementAlgorithmParity {
    double out_x = 0, out_y = 0;
    int arrow_below = 0;

    popclip_calculate_placement(500, 400, 100, 20, 1920, 1080, &out_x, &out_y, &arrow_below);

    XCTAssertEqualWithAccuracy(out_x, 470.0, 0.01);
    XCTAssertEqualWithAccuracy(out_y, 364.0, 0.01);
    XCTAssertEqual(arrow_below, 1, @"Arrow points down to selection below");

    popclip_calculate_placement(500, 30, 100, 20, 1920, 1080, &out_x, &out_y, &arrow_below);
    XCTAssertEqualWithAccuracy(out_y, 58.0, 0.01);
    XCTAssertEqual(arrow_below, 0, @"Arrow points up to selection above when flipped");
}

- (void)testPopClipExtensionYamlCompatibility {
    const char *yamlSnippet =
        "#popclip\n"
        "name: Translate to French\n"
        "icon: translate\n"
        "url: https://translate.google.com/?text=***\n";

    char nameBuf[128];
    int len = popclip_parse_yaml(yamlSnippet, nameBuf, sizeof(nameBuf));
    XCTAssertTrue(len > 0, @"YAML parsing should succeed");
    XCTAssertEqualObjects([NSString stringWithUTF8String:nameBuf], @"Translate to French");
}

- (void)testMemoryConsumptionUnder5MB {
    popclip_analyze_selection("https://github.com/justrach/nanoui");
    size_t engineBytes = popclip_get_engine_allocated_bytes();
    double engineKB = (double)engineBytes / 1024.0;
    NSLog(@"[XCTest Benchmark] Zig PopClip Dynamic Heap Memory: %.2f KB (%zu bytes)", engineKB, engineBytes);

    XCTAssertTrue(engineKB < 1024.0, @"Zig PopClip heap memory must be strictly under 1 MB (measured: %.2f KB)", engineKB);
}

- (void)testEndToEndSelectionToActions {
    const char *sample = "Quick brown fox";
    int count = popclip_analyze_selection(sample);
    XCTAssertTrue(count >= 7, @"Should generate Copy, Cut, Search, Case transforms, Markdown, Word Count");

    XCTAssertEqualObjects([NSString stringWithUTF8String:popclip_get_action_id(0)], @"copy");
    XCTAssertEqualObjects([NSString stringWithUTF8String:popclip_get_action_label(0)], @"Copy");
}

- (void)testAppendToClipboardAction {
    char buf[256];
    int len = popclip_append_clipboard_text("Existing clipboard line", "New appended text", buf, sizeof(buf));
    XCTAssertTrue(len > 0);
    XCTAssertEqualObjects([NSString stringWithUTF8String:buf], @"Existing clipboard line\nNew appended text");
}

- (void)testImageParityActionsPresence {
    int count = popclip_analyze_selection("企业文化");
    XCTAssertTrue(count > 0);

    BOOL foundTerminal = NO;
    BOOL foundAppend = NO;
    BOOL foundNotes = NO;

    for (int i = 0; i < count; i++) {
        const char *actId = popclip_get_action_id(i);
        const char *label = popclip_get_action_label(i);
        if (strcmp(actId, "terminal") == 0) {
            foundTerminal = YES;
            XCTAssertEqualObjects([NSString stringWithUTF8String:label], @">_");
        } else if (strcmp(actId, "append") == 0) {
            foundAppend = YES;
            XCTAssertEqualObjects([NSString stringWithUTF8String:label], @"+");
        } else if (strcmp(actId, "notes") == 0) {
            foundNotes = YES;
            XCTAssertEqualObjects([NSString stringWithUTF8String:label], @"Notes");
        }
    }

    XCTAssertTrue(foundTerminal, @"Terminal (>_) action must be present");
    XCTAssertTrue(foundAppend, @"Append (+) action must be present");
    XCTAssertTrue(foundNotes, @"Notes action must be present");
}

- (void)testConfigGetAndSet {
    char buf[256];
    int len = popclip_config_get("theme", buf, sizeof(buf));
    XCTAssertTrue(len > 0);
    XCTAssertEqualObjects([NSString stringWithUTF8String:buf], @"dark");

    int ok = popclip_config_set("theme", "light");
    XCTAssertEqual(ok, 1);

    len = popclip_config_get("theme", buf, sizeof(buf));
    XCTAssertEqualObjects([NSString stringWithUTF8String:buf], @"light");
}

@end
