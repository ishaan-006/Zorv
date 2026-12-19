import { expect, test, type Page } from '@playwright/test';

async function getDocText(page: Page): Promise<string> {
  return page.locator('.cm-content').evaluate((el) => {
    const clone = el.cloneNode(true) as HTMLElement;
    clone.querySelectorAll('.cm-remote-cursor').forEach((n) => n.remove());
    return clone.innerText.trimEnd();
  });
}

test('two-tab BroadcastChannel collab, offline divergence, per-peer undo, and encrypted IndexedDB reload', async ({
  context,
}) => {
  const tab1 = await context.newPage();
  await tab1.goto('/');

  const editor1 = tab1.locator('.cm-content');
  await expect(editor1).toBeVisible();

  await expect(tab1).toHaveURL(/\?room=studio-[0-9a-f]+#key=.+/);
  const roomUrl = tab1.url();

  const tab2 = await context.newPage();
  await tab2.goto(roomUrl);
  const editor2 = tab2.locator('.cm-content');
  await expect(editor2).toBeVisible();

  await expect(tab1.locator('.peer-count')).toContainText('1 peer');
  await expect(tab2.locator('.peer-count')).toContainText('1 peer');

  await editor1.click();
  await tab1.keyboard.type('Hello');
  await expect.poll(() => getDocText(tab2)).toBe('Hello');

  await editor2.click();
  await tab2.keyboard.press('End');
  await tab2.keyboard.type(' Zorv');
  await expect.poll(() => getDocText(tab1)).toBe('Hello Zorv');
  await expect.poll(() => getDocText(tab2)).toBe('Hello Zorv');

  await tab1.getByRole('button', { name: 'Simulate Offline' }).click();
  await expect(tab1.getByRole('button', { name: 'Go Online' })).toBeVisible();

  await editor1.click();
  await tab1.keyboard.press('End');
  await tab1.keyboard.type(' [A]');

  await editor2.click();
  await tab2.keyboard.press('End');
  await tab2.keyboard.type(' [B]');

  expect(await getDocText(tab1)).not.toContain('[B]');
  expect(await getDocText(tab2)).not.toContain('[A]');

  await tab1.getByRole('button', { name: 'Go Online' }).click();
  await expect.poll(() => getDocText(tab1)).toContain('[A]');
  await expect.poll(() => getDocText(tab1)).toContain('[B]');
  await expect.poll(() => getDocText(tab2)).toContain('[A]');
  await expect.poll(() => getDocText(tab2)).toContain('[B]');

  const convergedBeforeUndo = await getDocText(tab1);
  expect(await getDocText(tab2)).toBe(convergedBeforeUndo);

  const undoBtn = tab1.getByRole('button', { name: 'Undo', exact: true });
  await expect(undoBtn).toBeEnabled();
  await undoBtn.click();

  await expect.poll(() => getDocText(tab1)).not.toContain('[A]');
  await expect.poll(() => getDocText(tab1)).toContain('[B]');
  await expect.poll(() => getDocText(tab2)).not.toContain('[A]');
  await expect.poll(() => getDocText(tab2)).toContain('[B]');

  const convergedAfterUndo = await getDocText(tab1);
  expect(await getDocText(tab2)).toBe(convergedAfterUndo);

  await tab2.close();
  await tab1.reload();
  await expect(editor1).toBeVisible();
  await expect.poll(() => getDocText(tab1)).toBe(convergedAfterUndo);
  await expect(tab1.locator('[role="alert"]')).toHaveCount(0);
});
