<!-- intent-skills:start -->

## Skill Loading

Use the repository’s installed Intent. If it is unavailable, report the missing dependency instead of downloading a replacement.
Before editing files for a substantial task:

- Run `pnpm exec intent list` from the workspace root to see available local skills.
- If a listed skill matches the task, run `pnpm exec intent load <package>#<skill>` before changing files.
- Use the loaded `SKILL.md` guidance while making the change.
- Monorepos: when working across packages, run the skill check from the workspace root and prefer the local skill for the package being changed.
- Multiple matches: prefer the most specific local skill for the package or concern you are changing; load additional skills only when the task spans multiple packages or concerns.

<!-- intent-skills:end -->

<!-- BEGIN:turborepo-agent-rules -->

# This is NOT the Turborepo you know

Turborepo configuration, task behavior, and CLI commands can vary between installed versions and may differ from your training data. Resolve the `turbo` package from this file's directory or relevant workspace; in monorepos, it may not be visible from the repository root. For example, run `node -p "require.resolve('turbo/package.json')"` from a workspace that depends on `turbo`.

Read `docs/README.md` inside that installed package first, then read the relevant pages from its `docs/` directory before changing Turborepo configuration or commands. Heed deprecation notices. These bundled docs match the installed package version and are available without network access.

This block is written and re-added by `turbo` before repository-scoped commands when an AI agent is detected. In the Turborepo source repository, its template is defined in `crates/turborepo-cli/src/cli/agent_guidance.rs`. Removing the managed block while updates are enabled means a later qualifying invocation will add it again. Set `"agentGuidance": false` in the root `turbo.json` or `turbo.jsonc` to opt out; this does not remove an existing block. Keep the block committed with your work to avoid an uncommitted change on the next agent invocation.
<!-- END:turborepo-agent-rules -->

# Git Conventions

## Commit Rules

- Do not commit code automatically unless explicitly requested
- Ensure the code runs correctly before committing
- When working in any feature, create a feature branch or fix when fixing bugs
- Do not commit directly to main/master unless it is requested by user

## Commit Message Format

```
<type>(<scope>): <subject>
```

A space follows the colon. Type values:

| type     | Purpose                                    |
| -------- | ------------------------------------------ |
| feat     | New feature                                |
| fix      | Bug fix                                    |
| docs     | Documentation or comments                  |
| style    | Code formatting (no runtime impact)        |
| refactor | Refactoring (not a new feature or bug fix) |
| perf     | Performance optimization                   |
| test     | Adding tests                               |
| chore    | Build process or tooling changes           |

Use a list when there are more than two key points:

```
feat(web): implement email verification workflow

- Add email verification token generation service
- Create verification email template with dynamic links
- Add API endpoint for token validation
```

# Commit Convention and Best Practices

## Best Practices for Commits

### Atomic Commits

- **Atomic commits**: Each commit should contain related changes that serve a single purpose (feature subtask, issue fix, documentation or configuration changes, etc.).
- **Split large changes**: If changes touch multiple concerns, split them into separate description lines.

### Commit Message Style

- **Present tense, imperative mood**: Write commit messages as commands (e.g., "add feature" not "added feature").
- **No additional content**: NEVER add any extra content to commit messages such as "Generated with Claude Code", author information, or any other additions beyond the specified format.

## Guidelines for Splitting Commits

When analyzing the diff, suggest splitting commits based on these criteria:

1. **Unrelated concerns**: Changes to unrelated parts of the codebase.
2. **Different types of changes**: Mixing features, fixes, major refactoring, etc.
3. **File patterns**: Changes to different types of files (e.g., source code vs documentation).
4. **Logical grouping**: Changes that would be easier to understand or review separately.
5. **Size**: Very large changes that would be clearer if broken down.

## Commit Format Reference

For detailed commit message formatting rules and examples, see the commit message template:

- **Template file**: @.gitmessage in the project root
- **Usage with git**: `git config commit.template .gitmessage`

## Integration with Development Workflow

### With Claude Code Commands

- Use `/commit` command for automated commit message generation following these conventions
- The `/commit` command automatically applies the format rules and best practices
- Review generated commit messages to ensure they follow the atomic commit principle

### Manual Commits

When creating commits manually, always:

1. Review the staged changes to ensure they form a logical unit
2. Follow the conventional commit format from [Commit Format Reference](#commit-format-reference)
3. Consider splitting large changesets into multiple atomic commits
4. Use descriptive, imperative mood commit messages
