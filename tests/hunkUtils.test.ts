import { countDiffLines, detectPatchFileLifecycle } from '../src/lib/diffCount'
import { describe, expect, it } from 'vitest'
import { extractFileHeader, hunkHeading, splitRawPatch } from '../src/components/git/hunkUtils'

// A realistic multi-hunk unified diff for testing
const MULTI_HUNK_DIFF = `diff --git a/src/foo.ts b/src/foo.ts
index abc123..def456 100644
--- a/src/foo.ts
+++ b/src/foo.ts
@@ -1,5 +1,7 @@
 import { x } from 'y'
+import { z } from 'w'
 
 function foo() {
-  return x
+  return x + z
 }
@@ -10,3 +12,5 @@
 function bar() {
   return 1
 }
+function baz() {
+  return 2
+}`

const SINGLE_HUNK_DIFF = `diff --git a/src/bar.ts b/src/bar.ts
index abc123..def456 100644
--- a/src/bar.ts
+++ b/src/bar.ts
@@ -1,3 +1,4 @@
 function bar() {
-  return 1
+  return 2
 }`

const NEW_FILE_DIFF = `diff --git a/src/new.ts b/src/new.ts
new file mode 100644
index 0000000..abc1234
--- /dev/null
+++ b/src/new.ts
@@ -0,0 +1,3 @@
+export function newFunc() {
+  return 42
+}`

describe('extractFileHeader', () => {
  it('extracts lines before the first @@ header', () => {
    const header = extractFileHeader(MULTI_HUNK_DIFF)
    expect(header).toContain('diff --git')
    expect(header).toContain('--- a/src/foo.ts')
    expect(header).toContain('+++ b/src/foo.ts')
    expect(header).not.toContain('@@')
  })

  it('handles new file diffs', () => {
    const header = extractFileHeader(NEW_FILE_DIFF)
    expect(header).toContain('new file mode')
    expect(header).toContain('--- /dev/null')
    expect(header).not.toContain('@@')
  })
})

describe('splitRawPatch', () => {
  it('returns empty array for empty input', () => {
    expect(splitRawPatch('')).toEqual([])
  })

  it('returns empty array for combined conflict patches', () => {
    const combined = [
      'diff --cc src/app.ts',
      'index 1111111,2222222..0000000',
      '--- a/src/app.ts',
      '+++ b/src/app.ts',
      '@@@ -1,3 -1,3 +1,7 @@@',
      ' line 1',
      '++<<<<<<< HEAD',
      '+ ours',
      '++=======',
      ' +theirs',
      '++>>>>>>> other',
      ' line 3',
    ].join('\n')
    expect(splitRawPatch(combined)).toEqual([])

    const headerOnlyCombined = [
      'diff --cc src/app.ts',
      'index 1111111,2222222..0000000',
      '--- a/src/app.ts',
      '+++ b/src/app.ts',
    ].join('\n')
    expect(splitRawPatch(headerOnlyCombined)).toEqual([])
  })

  it('returns single patch for diff with no @@ hunks', () => {
    const noHunk = 'diff --git a/x b/x\nindex 123..456\n'
    const result = splitRawPatch(noHunk)
    expect(result).toHaveLength(1)
  })

  it('splits multi-hunk diff into separate patches', () => {
    const hunks = splitRawPatch(MULTI_HUNK_DIFF)
    expect(hunks).toHaveLength(2)
  })

  it('each hunk patch includes the file header', () => {
    const hunks = splitRawPatch(MULTI_HUNK_DIFF)
    for (const hunk of hunks) {
      expect(hunk).toContain('diff --git')
      expect(hunk).toContain('--- a/src/foo.ts')
      expect(hunk).toContain('+++ b/src/foo.ts')
    }
  })

  it('each hunk patch has exactly one @@ header', () => {
    const hunks = splitRawPatch(MULTI_HUNK_DIFF)
    for (const hunk of hunks) {
      const atAtCount = (hunk.match(/@@ /g) ?? []).length
      expect(atAtCount).toBe(1)
    }
  })

  it('handles single-hunk diff', () => {
    const hunks = splitRawPatch(SINGLE_HUNK_DIFF)
    expect(hunks).toHaveLength(1)
    expect(hunks[0]).toContain('@@ -1,3 +1,4 @@')
  })

  it('handles new file diffs', () => {
    const hunks = splitRawPatch(NEW_FILE_DIFF)
    expect(hunks).toHaveLength(1)
    expect(hunks[0]).toContain('new file mode')
    expect(hunks[0]).toContain('@@ -0,0 +1,3 @@')
  })

  it('normalizes CRLF line endings', () => {
    const crlfDiff = MULTI_HUNK_DIFF.replace(/\n/g, '\r\n')
    const hunks = splitRawPatch(crlfDiff)
    expect(hunks).toHaveLength(2)
    // No \r should remain in the output
    for (const hunk of hunks) {
      expect(hunk).not.toContain('\r')
    }
  })
})

describe('hunkHeading', () => {
  it('extracts the @@ header line', () => {
    const patch = `diff --git a/x b/x
--- a/x
+++ b/x
@@ -10,5 +10,7 @@
 context
+added`
    expect(hunkHeading(patch)).toBe('@@ -10,5 +10,7 @@')
  })

  it("returns 'Hunk' when no @@ line found", () => {
    expect(hunkHeading('no hunk here')).toBe('Hunk')
  })

  it('truncates long @@ headers to 60 chars', () => {
    const longHeader =
      '@@ -1,5 +1,7 @@ function someVeryLongFunctionNameThatExceedsTheLimit(args: string) {'
    const result = hunkHeading(longHeader)
    expect(result.length).toBeLessThanOrEqual(60)
  })
})

describe('per-hunk counts agree with the whole patch', () => {
  it('sums to the total the pane shows, including a removed markdown rule', () => {
    const raw = [
      'diff --git a/README.md b/README.md',
      'index 1111111..2222222 100644',
      '--- a/README.md',
      '+++ b/README.md',
      '@@ -1,5 +1,3 @@',
      ' title',
      '',
      '---- ',
      '-old line',
      '+new line',
      ' after',
      '@@ -10,3 +8,3 @@',
      '-second hunk out',
      '+second hunk in',
      ' tail',
    ].join('\n')

    const hunks = splitRawPatch(raw)
    const perHunk = hunks.reduce(
      (total, hunk) => {
        const counts = countDiffLines(hunk)
        return { added: total.added + counts.added, removed: total.removed + counts.removed }
      },
      { added: 0, removed: 0 }
    )

    expect(hunks).toHaveLength(2)
    expect(perHunk).toEqual(countDiffLines(raw))
    expect(countDiffLines(raw)).toEqual({ added: 2, removed: 3 })
  })
})

describe('detectPatchFileLifecycle', () => {
  it('detects new and deleted files from patch headers, including empty and binary files', () => {
    expect(detectPatchFileLifecycle(NEW_FILE_DIFF)).toEqual({ isNew: true, isDeleted: false })

    const emptyNew = [
      'diff --git a/empty.txt b/empty.txt',
      'new file mode 100644',
      'index 0000000..e69de29',
    ].join('\n')
    expect(detectPatchFileLifecycle(emptyNew)).toEqual({ isNew: true, isDeleted: false })

    const binaryNew = [
      'diff --git a/img.png b/img.png',
      'new file mode 100644',
      'index 0000000..1234567',
      'Binary files /dev/null and b/img.png differ',
    ].join('\n')
    expect(detectPatchFileLifecycle(binaryNew)).toEqual({ isNew: true, isDeleted: false })

    const binaryDeleted = [
      'diff --git a/img.png b/img.png',
      'deleted file mode 100644',
      'index 1234567..0000000',
      'Binary files a/img.png and /dev/null differ',
    ].join('\n')
    expect(detectPatchFileLifecycle(binaryDeleted)).toEqual({ isNew: false, isDeleted: true })
  })

  it('returns false/false for add-only edits, remove-only edits, pure renames, and body markers', () => {
    const addOnly = [
      'diff --git a/a.ts b/a.ts',
      'index 1111111..2222222 100644',
      '--- a/a.ts',
      '+++ b/a.ts',
      '@@ -1,2 +1,3 @@',
      ' keep',
      '+added line',
    ].join('\n')
    expect(detectPatchFileLifecycle(addOnly)).toEqual({ isNew: false, isDeleted: false })

    const removeOnly = [
      'diff --git a/a.ts b/a.ts',
      'index 1111111..2222222 100644',
      '--- a/a.ts',
      '+++ b/a.ts',
      '@@ -1,3 +1,2 @@',
      ' keep',
      '-removed line',
    ].join('\n')
    expect(detectPatchFileLifecycle(removeOnly)).toEqual({ isNew: false, isDeleted: false })

    const pureRename = [
      'diff --git a/old.ts b/new.ts',
      'similarity index 100%',
      'rename from old.ts',
      'rename to new.ts',
    ].join('\n')
    expect(detectPatchFileLifecycle(pureRename)).toEqual({ isNew: false, isDeleted: false })

    const bodyMarkers = [
      'diff --git a/doc.md b/doc.md',
      'index 1111111..2222222 100644',
      '--- a/doc.md',
      '+++ b/doc.md',
      '@@ -1,2 +1,4 @@',
      ' intro',
      '+--- /dev/null',
      '++++ /dev/null',
    ].join('\n')
    expect(detectPatchFileLifecycle(bodyMarkers)).toEqual({ isNew: false, isDeleted: false })
  })

  it('handles CRLF line endings and returns false/false for multi-file patches', () => {
    expect(detectPatchFileLifecycle(NEW_FILE_DIFF.replace(/\n/g, '\r\n'))).toEqual({
      isNew: true,
      isDeleted: false,
    })

    const multiFile = `${NEW_FILE_DIFF}\n${SINGLE_HUNK_DIFF}`
    expect(detectPatchFileLifecycle(multiFile)).toEqual({ isNew: false, isDeleted: false })
  })
})
