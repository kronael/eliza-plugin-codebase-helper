# Next Steps: Publishing to npm

## Repository Setup

```bash
cd ~/app/eliza-plugin-codebase-helper
git init
git add .
git commit -m "Initial commit"
git remote add origin git@github.com:kronael/eliza-plugin-codebase-helper.git
git push -u origin main
```

## Publishing

### Test Publish (Dry Run)
```bash
npm publish --dry-run
```

This will show you exactly what files will be published without actually publishing.

### Publish to npm
```bash
npm publish
```

This will publish `@elizaos/plugin-codebase-helper` version 0.1.0 to the public npm registry.

## Installation (After Publishing)

Users can install with:
```bash
npm install @elizaos/plugin-codebase-helper
# or
bun add @elizaos/plugin-codebase-helper
```

## What's Included

- ✓ Package name: `@elizaos/plugin-codebase-helper`
- ✓ Version: 0.1.0
- ✓ TypeScript declarations (.d.ts files)
- ✓ MIT License
- ✓ Author: Ondrej Vostal <ondrej@vostal.net>
- ✓ Repository: github.com/kronael/eliza-plugin-codebase-helper
- ✓ Public access configured
- ✓ Modern exports field
- ✓ Comprehensive keywords for discoverability

## Files Published to npm

Only these files will be published (per `files` array in package.json):
- dist/
- README.md
- LICENSE

Documentation files (README.evangelist.md, ARCHITECTURE.evangelist.md, TEACHING.md, etc.) are in the repo but NOT published to npm.
