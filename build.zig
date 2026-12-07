const std = @import("std");

const frameworks = [_][]const u8{ "AppKit", "WebKit", "Metal", "QuartzCore", "CoreText", "CoreGraphics", "CoreFoundation", "Foundation", "ImageIO", "UniformTypeIdentifiers", "CoreVideo", "ApplicationServices" };

pub fn build(b: *std.Build) void {
    const target = b.standardTargetOptions(.{});
    const optimize = b.standardOptimizeOption(.{});

    const nanoui_mod = b.dependency("nanoui", .{ .target = target, .optimize = optimize }).module("nanoui");

    // Main executable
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

    // Shared library for XCTest and C callers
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

    // Run step
    const run_cmd = b.addRunArtifact(exe);
    run_cmd.step.dependOn(b.getInstallStep());
    run_cmd.addPassthruArgs();
    const run_step = b.step("run", "Run PopClip Zig");
    run_step.dependOn(&run_cmd.step);

    // Unit tests
    const unit_tests = b.addTest(.{
        .root_module = b.createModule(.{
            .root_source_file = b.path("src/actions.zig"),
            .target = target,
            .optimize = optimize,
        }),
    });
    const run_unit_tests = b.addRunArtifact(unit_tests);

    const test_step = b.step("test", "Run unit tests");
    test_step.dependOn(&run_unit_tests.step);
}
