import { expect, test } from './fixtures.ts';
import { fakeSupabase, person, quiet, signedIn } from './fake-supabase.ts';
import { APP_URL } from './urls.ts';
import { showView } from './views.ts';
import { clickAt, frameOf, selection } from './rendered-support.ts';

const path = 'reading-selection.md';
const target = 'Passage 35 keeps selected words in the middle of the document.';
const note = `# Reading together\n\n${Array.from({ length: 70 }, (_, index) => index === 34
  ? target : `Passage ${index + 1} remains available while another person edits.`).join('\n\n')}\n`;

for (const backward of [false, true]) test(`rendered ${backward ? 'backward' : 'forward'} selection survives remote edits around its unchanged paragraph`, { tag: '@mobile-parity' }, async ({ page }) => {
  test.setTimeout(60_000);
  const fake = await fakeSupabase(page);
  const id = crypto.randomUUID();
  const remote = fake.server.remote(person.id);
  await remote.createProject(id, 'Reading selection');
  await remote.saveFiles(id, crypto.randomUUID(), [{ op: 'put', path, content: note }]);
  await signedIn(page);
  await page.goto(new URL(`projects/${id}/${path}`, APP_URL).href);
  await showView(page, 'Rendered');
  await expect(frameOf(page).getByText(target, { exact: true })).toBeAttached();
  await quiet(fake);

  const words = 'selected words';
  await clickAt(page, target, target.indexOf(words) + (backward ? words.length : 0));
  for (let index = 0; index < words.length; index++) await page.keyboard.press(backward ? 'Shift+ArrowLeft' : 'Shift+ArrowRight');
  await expect.poll(() => selection(page)).toMatchObject({ text: words, collapsed: false, focused: true });
  const before = await selection(page);

  const changed = note.replace('# Reading together', '# Revised introduction')
    .replace('Passage 70 remains available while another person edits.', 'The conclusion changed independently.');
  await fake.agentChanges.save(person.id, id, path, changed);
  fake.signal(id, fake.server.projects.get(id)!.revision);
  await expect(frameOf(page).getByRole('heading', { name: 'Revised introduction' })).toBeAttached();
  await expect(frameOf(page).getByText('The conclusion changed independently.', { exact: true })).toBeAttached();
  await quiet(fake);
  await expect.poll(() => selection(page)).toEqual(before);

  // Real typing and saving prove the actual selection range survived, rather
  // than merely leaving a highlight over stale DOM while authority changed.
  await page.keyboard.insertText('replacement text');
  await expect(frameOf(page).getByText(target.replace(words, 'replacement text'), { exact: true })).toBeVisible();
  await page.keyboard.press('ControlOrMeta+s');
  await expect.poll(() => fake.server.content(id, path)).toBe(changed.replace(words, 'replacement text'));
});

test('an unchanged chart at the viewport boundary stays in place while surrounding prose changes', { tag: '@mobile-parity' }, async ({ page }) => {
  test.setTimeout(60_000);
  const fake = await fakeSupabase(page);
  const id = crypto.randomUUID();
  const chartPath = 'reading-chart.mdx';
  const chartSource = `<ChartContainer config={{ apples: { label: "Apples", color: "rgb(200, 60, 40)" } }} aria-label="Fruit orders" style={{height: 600}}>
  <BarChart data={[{ month: "Jan", apples: 3 }, { month: "Feb", apples: 5 }]}>
    <Bar dataKey="apples" fill="var(--color-apples)" isAnimationActive={false} />
  </BarChart>
</ChartContainer>`;
  const content = note.replace(target, chartSource);
  const remote = fake.server.remote(person.id);
  await remote.createProject(id, 'Reading charts');
  await remote.saveFiles(id, crypto.randomUUID(), [{ op: 'put', path: chartPath, content }]);
  await signedIn(page);
  await page.goto(new URL(`projects/${id}/${chartPath}`, APP_URL).href);
  await showView(page, 'Rendered');
  const chart = frameOf(page).getByRole('group', { name: 'Fruit orders' });
  await expect(chart.locator('svg .recharts-bar-rectangle')).toHaveCount(2);
  const retainedFrame = await page.locator('iframe[title="Isolated document preview"]').elementHandle();
  await chart.evaluate(element => scrollBy(0, element.getBoundingClientRect().top + 40));
  await expect.poll(() => chart.evaluate(element => Math.abs(element.getBoundingClientRect().top + 40))).toBeLessThanOrEqual(2);
  await chart.evaluate(element => {
    const watch = { top: element.getBoundingClientRect().top, samples: [] as number[], missing: 0, stopped: false };
    Object.assign(window, { __chartReadingWatch: watch });
    const sample = () => {
      if (watch.stopped) return;
      const current = document.querySelector('[data-component="ChartContainer"]');
      if (current?.querySelectorAll('svg .recharts-bar-rectangle').length === 2) watch.samples.push(current.getBoundingClientRect().top);
      else watch.missing++;
      requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  });
  const changed = content.replace('# Reading together', '# Updated chart introduction\n\nA new paragraph before the chart.')
    .replace('Passage 70 remains available while another person edits.', 'An updated chart conclusion.');
  await fake.agentChanges.save(person.id, id, chartPath, changed);
  fake.signal(id, fake.server.projects.get(id)!.revision);
  await expect(frameOf(page).getByRole('heading', { name: 'Updated chart introduction' })).toBeAttached();
  await expect(frameOf(page).getByText('An updated chart conclusion.', { exact: true })).toBeAttached();
  await quiet(fake);
  await expect.poll(() => chart.evaluate(() => (window as unknown as {__chartReadingWatch: {samples: number[]}}).__chartReadingWatch.samples.length)).toBeGreaterThan(15);
  const observation = await chart.evaluate(() => {
    const watch = (window as unknown as {__chartReadingWatch: {top: number; samples: number[]; missing: number; stopped: boolean}}).__chartReadingWatch;
    watch.stopped = true;
    return { missing: watch.missing, largestJump: Math.max(...watch.samples.map(top => Math.abs(top - watch.top))) };
  });
  expect(observation.missing).toBe(0);
  expect(observation.largestJump).toBeLessThanOrEqual(2);
  expect(await retainedFrame!.evaluate(element => element.isConnected)).toBe(true);
  await expect(page.getByRole('tab', { name: /unsaved changes/ })).toHaveCount(0);
});
