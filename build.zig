const std = @import("std");

const frameworks = [_][]const u8{ "AppKit", "WebKit", "Metal", "QuartzCore", "CoreText", "CoreGraphics", "CoreFoundation", "Foundation", "ImageIO", "UniformTypeIdentifiers", "CoreVideo", "ApplicationServices" };

pub fn build(b: *std.Build) void {
    const target = b.standardTargetOptions(.{});
    const optimize = b.standardOptimizeOption(.{});

    const nanoui_mod = b.dependency("nanoui", .{ .target = target, .optimize = optimize }).module("nanoui");

    const exe = b.addExecutable(.{
        .name = "popzlip",
        .root_module = b.createModule(.{
            .root_source_file = b.path("src/main.zig"),
            .target = target,
            .optimize = optimize,
            .link_libc = true,
            .imports = &.{
                .{ .name = "nanoui", .module = nanoui_mod },
            },
        }),
    });
    for (frameworks) |f| {
        exe.root_module.linkFramework(f, .{});
    }
    exe.root_module.linkSystemLibrary("objc", .{});
    exe.root_module.addCSourceFile(.{ .file = b.path("src/event_tap.m"), .flags = &.{"-fobjc-arc"} });
    b.installArtifact(exe);

    const lib = b.addLibrary(.{
        .name = "zigpopclip",
        .linkage = .dynamic,
        .root_module = b.createModule(.{
            .root_source_file = b.path("src/c_api.zig"),
            .target = target,
            .optimize = optimize,
            .link_libc = true,
        }),
    });
    for (frameworks) |f| {
        lib.root_module.linkFramework(f, .{});
    }
    lib.root_module.linkSystemLibrary("objc", .{});
    lib.root_module.addCSourceFile(.{ .file = b.path("src/event_tap.m"), .flags = &.{"-fobjc-arc"} });
    b.installArtifact(lib);

    const run_cmd = b.addRunArtifact(exe);
    run_cmd.step.dependOn(b.getInstallStep());
    run_cmd.addPassthruArgs();
    const run_step = b.step("run", "Run PopClip Zig");
    run_step.dependOn(&run_cmd.step);

    const test_step = b.step("test", "Run unit tests");

    const pure_test_files = [_][]const u8{
        "src/actions.zig",
        "src/placement.zig",
        "src/config.zig",
    };
    for (pure_test_files) |path| {
        const t = b.addTest(.{
            .root_module = b.createModule(.{
                .root_source_file = b.path(path),
                .target = target,
                .optimize = optimize,
            }),
        });
        const run_t = b.addRunArtifact(t);
        test_step.dependOn(&run_t.step);
    }

    const macos_tests = b.addTest(.{
        .root_module = b.createModule(.{
            .root_source_file = b.path("src/macos.zig"),
            .target = target,
            .optimize = optimize,
            .link_libc = true,
        }),
    });
    const run_macos_tests = b.addRunArtifact(macos_tests);
    test_step.dependOn(&run_macos_tests.step);

    const mcp_tests = b.addTest(.{
        .root_module = b.createModule(.{
            .root_source_file = b.path("src/mcp.zig"),
            .target = target,
            .optimize = optimize,
            .link_libc = true,
            .imports = &.{
                .{ .name = "nanoui", .module = nanoui_mod },
            },
        }),
    });
    const run_mcp_tests = b.addRunArtifact(mcp_tests);
    test_step.dependOn(&run_mcp_tests.step);
}
