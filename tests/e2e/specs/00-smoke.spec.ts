/** Harness smoke: stack up, fixture project registered via API, editor reachable. */
import { fixtureProject, startBuild, waitForBuild } from '../support/api';
import { editorCursor, editorText, expect, openFile, openEditor, placeCursor, statusBar, test } from '../support/fixtures';

test('the editor opens a fixture file', async ({ page }) => {
  const { project } = await fixtureProject('thesis');
  await openEditor(page, project.id);
  await openFile(page, 'chapters/intro.tex');
  await expect.poll(() => editorText(page)).toContain('\\section{Introducción}');
  await placeCursor(page, 'Motivación');
  expect(await editorCursor(page)).toEqual({ line: 5, col: 13 });
  await expect(statusBar(page)).toContainText('Ln 5, Col 13');
});

test('worker builds a trusted fixture with the real TeX toolchain', async () => {
  const { project } = await fixtureProject('thesis', { trusted: true });
  const build = await startBuild(project.id);
  const done = await waitForBuild(project.id, build.id, 110_000);
  expect(done.status, JSON.stringify(done)).toBe('succeeded');
});
