# popzlip

macOS text-selection action toolbar and MCP server. Active implementation: `scriptc/` (TypeScript compiled via `scriptc` + AppKit shim). Legacy implementation: `src/` (Zig + NanoUI).

## Commands

```bash
# Active implementation (scriptc/)
cd scriptc && bun run verify:contracts && bun test test
cd scriptc && bun run build        # macOS 15+, builds build/popzlip and build/PopzlipTS.app

# Legacy Zig implementation (macOS 13+, Zig 0.18)
zig build && zig build test
```

## MCP Server

```json
{ "mcpServers": { "popzlip": { "command": "/path/to/popzlip", "args": ["--mcp"] } } }
```

Inspired by [PopClip](https://www.popclip.app/), [Xpop](https://github.com/DongqiShen/Xpop), and [NanoUI](https://github.com/justrach/nanoui).
