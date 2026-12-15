const { test, expect } = require('@playwright/test');
const { json, mockApi, signIn, dashboardSummary, siteRow } = require('./helpers');
const { makePdf } = require('./pdf');

const PDF = makePdf('Toolbox talk register');
const inTwoDays = () => new Date(Date.now() + 36 * 3600e3).toISOString();
const talk = (over = {}) => ({
  id: 7, site_id: 1, site_name: 'Msasa Depot', region: 'Harare', week_of: '2026-10-19', title: 'Safe refuelling',
  attendees: 14, notes: null, filename: 'register.pdf', content_type: 'application/pdf', size: PDF.length, can_view: true,
  submitted_by_name: 'Tendai Moyo', submitted_at: new Date().toISOString(), updated_at: null, ...over,
});
const current = (over = {}) => ({
  today: '2026-10-19', week_of: '2026-10-19', open: true, deadline: inTwoDays(), next_open: null, talk: null,
  cumulative: { due: 4, done: 3, rate: 75, missed_weeks: ['2026-10-05'] }, tracking_since: '2026-09-21', ...over,
});

test('while the window is open the site manager submits the toolbox talk with its register', async ({ page }) => {
  let sent = null;
  let state = current();
  await mockApi(page, {
    'GET /safety-talks/current': () => null,
    'GET /safety-talks/overview': { talks: [], sites: [], missed: [] },
    'POST /safety-talks': (route, req) => {
      sent = req.postDataBuffer().toString('latin1');
      state = current({ talk: talk() });
      return route.fulfill(json(201, talk()));
    },
  });
  await page.route('http://api.test/safety-talks/current', (route) => route.request().method() === 'OPTIONS'
    ? route.fallback() : route.fulfill(json(200, state)));
  await signIn(page, { role: 'site_manager', site_id: 1 });
  await page.locator('#app-sidebar').getByRole('link', { name: 'SHE Talks & Training' }).click();

  const week = page.getByRole('region', { name: "This week's talk" });
  await expect(week).toContainText("This week's talk is due");
  await expect(week).toContainText('submissions close at the end of');
  await expect(page.getByRole('region', { name: 'Completion rate' })).toContainText('75%');
  await expect(page.getByRole('region', { name: 'Missed weeks' })).toContainText(/Oct 5|5 Oct/);

  const form = page.getByRole('form', { name: "Submit this week's talk" });
  await form.getByRole('button', { name: 'Submit talk' }).click();
  await expect(form.getByRole('alert')).toContainText('title');
  await form.getByLabel('Title of the talk').fill('Safe refuelling');
  await form.getByLabel('People present').fill('14');
  await form.getByLabel('Document').setInputFiles({ name: 'register.pdf', mimeType: 'application/pdf', buffer: PDF });
  await form.getByRole('button', { name: 'Submit talk' }).click();

  await expect(week).toContainText("This week's talk is in");
  await expect(week).toContainText('Safe refuelling');
  for (const part of ['name="title"\r\n\r\nSafe refuelling', 'name="attendees"\r\n\r\n14', 'filename="register.pdf"']) {
    expect(sent).toContain(part);
  }
});

test('after Tuesday the week is closed and nothing can be submitted', async ({ page }) => {
  await mockApi(page, {
    'GET /safety-talks/current': current({ open: false, week_of: null, deadline: null, next_open: '2026-10-25' }),
    'GET /safety-talks/overview': { talks: [talk()], sites: [], missed: [] },
    'GET /safety-talks/7/view': (route) => route.fulfill({ status: 200, contentType: 'application/pdf', body: PDF, headers: { 'access-control-allow-origin': '*' } }),
  });
  await signIn(page, { role: 'site_manager', site_id: 1 });
  await page.goto('/trainings');
  await expect(page.getByRole('region', { name: "This week's talk" })).toContainText('Submissions are closed');
  await expect(page.getByRole('region', { name: "This week's talk" })).toContainText('from Sunday until the end of Tuesday');
  await expect(page.getByRole('region', { name: "This week's talk" })).toContainText(/Sunday, (25 October|October 25)/);
  await expect(page.getByRole('form', { name: "Submit this week's talk" })).toHaveCount(0);
  await page.getByRole('button', { name: 'Open Safe refuelling' }).click();
  await expect(page.getByRole('dialog', { name: 'Safe refuelling' }).getByRole('img', { name: 'Page 1 of 1' })).toBeVisible();
});

test('the SHE team tracks every site: missed weeks, sites still to submit, and filters', async ({ page }) => {
  const asked = [];
  await mockApi(page, {
    'GET /sites': [{ id: 1, name: 'Msasa Depot', region: 'Harare' }, { id: 2, name: 'Borrowdale', region: 'Harare' },
      { id: 3, name: 'Bulawayo Depot', region: 'Bulawayo' }],
    'GET /safety-talks/overview': (route, req) => {
      const q = new URL(req.url()).searchParams;
      asked.push(`${q.get('period')}|${q.get('region') || ''}|${q.get('site_id') || ''}`);
      return route.fulfill(json(200, {
        period: q.get('period'), regions: ['Bulawayo', 'Harare'],
        this_week: { week_of: '2026-10-19', open: true, deadline: inTwoDays(), pending: [{ site_id: 2, name: 'Borrowdale', region: 'Harare', managers: ['Rudo Moyo'] }] },
        totals: { due: 8, done: 6, missed: 2, rate: 75, sites: 2, attendees: 84 },
        sites: [
          { site_id: 1, name: 'Msasa Depot', region: 'Harare', managers: ['Tendai Moyo'], due: 4, done: 4, rate: 100, missed_weeks: [], this_week_open: true, this_week_done: true },
          { site_id: 2, name: 'Borrowdale', region: 'Harare', managers: ['Rudo Moyo'], due: 4, done: 2, rate: 50, missed_weeks: ['2026-10-12', '2026-10-05'], this_week_open: true, this_week_done: false },
        ],
        missed: [{ site_id: 2, name: 'Borrowdale', region: 'Harare', managers: ['Rudo Moyo'], week_of: '2026-10-12' },
          { site_id: 2, name: 'Borrowdale', region: 'Harare', managers: ['Rudo Moyo'], week_of: '2026-10-05' }],
        talks: [talk()],
      }));
    },
  });
  await signIn(page, { role: 'she_team' });
  await page.goto('/trainings');
  await expect(page.locator('.dash-kpi').first()).toContainText('75%');
  // before the deadline only "Still to submit" shows; "Missed" appears once the deadline has passed
  const pending = page.getByRole('region', { name: 'Still to submit' });
  await expect(pending).toContainText('1 site');
  await expect(pending.locator('li')).toHaveCount(1);
  await expect(pending).toContainText('Borrowdale');
  await expect(pending).toContainText('Rudo Moyo');
  await expect(page.getByRole('region', { name: 'Missed talks' })).toHaveCount(0);
  // one column for how a site is doing, worst first
  const completion = page.getByRole('region', { name: 'Completion by site' });
  await expect(completion.locator('thead th')).toHaveText(['Site', 'Region', 'Site manager', 'Talks submitted']);
  await expect(completion.getByRole('row').nth(1)).toContainText('Borrowdale');
  await expect(completion.getByRole('row', { name: /Borrowdale/ })).toContainText('2 of 4 · 50%');
  await expect(completion.getByRole('row', { name: /Msasa Depot/ })).toContainText('4 of 4 · 100%');
  await expect(page.getByRole('region', { name: 'Submitted talks' })).toContainText('Safe refuelling');

  await page.getByLabel('Region').selectOption('Bulawayo');
  await expect.poll(() => asked.at(-1)).toBe('month|Bulawayo|');
  await expect(page.getByLabel('Site', { exact: true }).locator('option')).toHaveText(['All sites', 'Bulawayo Depot']);
  await page.getByLabel('Period').selectOption({ label: 'Last 3 months' });
  await expect.poll(() => asked.at(-1)).toBe('3m|Bulawayo|');
  await page.getByLabel('Site', { exact: true }).selectOption({ label: 'Bulawayo Depot' });
  await expect.poll(() => asked.at(-1)).toBe('3m|Bulawayo|3');
});

test('the SHE team records a fire fighting training with its supporting document', async ({ page }) => {
  let sent = null;
  const saved = { id: 5, site_id: 1, user_id: 1, training_module: 'Fire fighting', personnel: 'Tendai Moyo, Farai Moyo',
    trainer_name: 'Rudo Chikore', trained_employees: 2, total_employees: 2, date: '2026-10-10T00:00:00', type: null,
    comments: null, document_name: 'attendance.pdf', document_type: 'application/pdf', document_size: 100,
    has_document: true, document_viewable: true };
  let list = [];
  await mockApi(page, {
    'GET /sites': [{ id: 1, name: 'Msasa Depot' }],
    'GET /trainings': () => null,
    'POST /trainings/record': (route, req) => { sent = req.postDataBuffer().toString('latin1'); list = [saved]; return route.fulfill(json(201, saved)); },
  });
  await page.route('http://api.test/trainings/', (route) => route.request().method() === 'GET'
    ? route.fulfill(json(200, list)) : route.fallback());
  await signIn(page, { role: 'she_team' });
  await page.goto('/trainings?tab=trainings');
  await page.getByRole('button', { name: 'Record a training' }).click();
  const form = page.getByRole('form', { name: 'Record a training' });
  await form.getByLabel('Date').fill('2026-10-10');
  await form.getByRole('checkbox', { name: 'Msasa Depot' }).check();
  await form.getByLabel('Name of training').fill('Fire fighting');
  await form.getByLabel('Trainer').fill('Rudo Chikore');
  await form.getByLabel('Personnel trained').fill('Tendai Moyo, Farai Moyo');
  await form.getByLabel('Number trained').fill('2');
  await form.getByRole('button', { name: 'Record training' }).click();
  await expect(form.getByRole('alert')).toContainText('supporting document');
  await form.getByLabel('Supporting document').setInputFiles({ name: 'attendance.pdf', mimeType: 'application/pdf', buffer: PDF });
  await form.getByRole('button', { name: 'Record training' }).click();

  const row = page.getByRole('region', { name: 'Trainings' }).getByRole('row', { name: /Fire fighting/ });
  await expect(row).toContainText('Rudo Chikore');
  await expect(row).toContainText('Tendai Moyo, Farai Moyo');
  await expect(row.getByRole('button', { name: 'Open Fire fighting' })).toBeVisible();
  for (const part of ['name="date"\r\n\r\n2026-10-10', 'name="site_id"\r\n\r\n1', 'name="training_module"\r\n\r\nFire fighting',
    'name="trainer_name"\r\n\r\nRudo Chikore', 'name="trained_employees"\r\n\r\n2', 'filename="attendance.pdf"']) expect(sent).toContain(part);
});

test('an online training carries the link to its recording, which sites open in a new tab', async ({ page }) => {
  let sent = null;
  const link = 'https://glowpetroleum-my.sharepoint.com/:f:/g/personal/she/recording';
  const saved = { id: 6, site_id: 1, user_id: 1, training_module: 'Spill response (online)', personnel: 'All site managers',
    trainer_name: 'Rudo Chikore', trained_employees: 9, total_employees: 9, date: '2026-10-12T00:00:00', type: null,
    comments: null, has_document: false, video_link: link };
  let list = [];
  await mockApi(page, {
    'GET /sites': [{ id: 1, name: 'Msasa Depot' }],
    'POST /trainings/record': (route, req) => { sent = req.postDataBuffer().toString('latin1'); list = [saved]; return route.fulfill(json(201, saved)); },
  });
  await page.route('http://api.test/trainings/', (route) => route.request().method() === 'GET'
    ? route.fulfill(json(200, list)) : route.fallback());
  await signIn(page, { role: 'she_team' });
  await page.goto('/trainings?tab=trainings');
  await page.getByRole('button', { name: 'Record a training' }).click();
  const form = page.getByRole('form', { name: 'Record a training' });
  await form.getByLabel('Date').fill('2026-10-12');
  await form.getByRole('checkbox', { name: 'Msasa Depot' }).check();
  await form.getByLabel('Name of training').fill('Spill response (online)');
  await form.getByLabel('Trainer').fill('Rudo Chikore');
  await form.getByLabel('Personnel trained').fill('All site managers');
  await form.getByLabel('Number trained').fill('9');
  await form.getByLabel('Recording link (online training)').fill('http://onedrive.live.com/recording');
  await form.getByRole('button', { name: 'Record training' }).click();
  await expect(form.getByRole('alert')).toContainText('https://');
  await form.getByLabel('Recording link (online training)').fill(link);
  await form.getByRole('button', { name: 'Record training' }).click();
  await expect.poll(() => sent).toContain(`name="video_link"\r\n\r\n${link}`);

  const watch = page.getByRole('link', { name: /Watch the recording of Spill response/ });
  await expect(watch).toHaveAttribute('href', link);
  await expect(watch).toHaveAttribute('target', '_blank');
  await expect(watch).toHaveAttribute('rel', /noopener/);
});

test('one training given to several sites at once records each site with its own number trained', async ({ page }) => {
  let sent = null;
  const base = { training_module: 'First aid (joint)', personnel: 'Forecourt attendants', trainer_name: 'Rudo Chikore',
    date: '2026-10-12T00:00:00', type: null, comments: null, has_document: false, user_id: 1,
    video_link: 'https://onedrive.live.com/first-aid', session_id: 'abc', session_sites: [1, 2] };
  let list = [];
  await mockApi(page, {
    'GET /sites': [{ id: 1, name: 'Msasa Depot', region: 'Harare' }, { id: 2, name: 'Gokwe Energy Centre', region: 'Midlands' }],
    'POST /trainings/record': (route, req) => {
      sent = req.postDataBuffer().toString('latin1');
      list = [{ ...base, id: 21, site_id: 1, trained_employees: 5, total_employees: 5 },
        { ...base, id: 22, site_id: 2, trained_employees: 7, total_employees: 7 }];
      return route.fulfill(json(201, list[0]));
    },
  });
  await page.route('http://api.test/trainings/', (route) => route.request().method() === 'GET'
    ? route.fulfill(json(200, list)) : route.fallback());
  await signIn(page, { role: 'she_team' });
  await page.goto('/trainings?tab=trainings');
  await page.getByRole('button', { name: 'Record a training' }).click();
  const form = page.getByRole('form', { name: 'Record a training' });
  await form.getByLabel('Date').fill('2026-10-12');
  await form.getByRole('checkbox', { name: 'Msasa Depot' }).check();
  await form.getByRole('checkbox', { name: 'Gokwe Energy Centre' }).check();
  await form.getByLabel('Name of training').fill('First aid (joint)');
  await form.getByLabel('Trainer').fill('Rudo Chikore');
  await form.getByLabel('Personnel trained').fill('Forecourt attendants');
  await form.getByLabel('Recording link (online training)').fill('https://onedrive.live.com/first-aid');
  await form.getByLabel('Number trained at Msasa Depot').fill('5');
  await form.getByRole('button', { name: 'Record training' }).click();
  await expect(form.getByRole('alert')).toContainText('Gokwe Energy Centre');
  await form.getByLabel('Number trained at Gokwe Energy Centre').fill('7');
  await form.getByRole('button', { name: 'Record training' }).click();
  await expect.poll(() => sent).toContain('name="site_id"\r\n\r\n1');
  expect(sent.match(/name="site_id"\r\n\r\n(\d+)/g).map((m) => m.slice(-1))).toEqual(['1', '2']);
  expect(sent.match(/name="trained_employees"\r\n\r\n(\d+)/g).map((m) => m.slice(-1))).toEqual(['5', '7']);

  // shown as one training: both sites, 12 people in all
  const row = page.getByRole('region', { name: 'Trainings' }).getByRole('row', { name: /First aid \(joint\)/ });
  await expect(row).toHaveCount(1);
  await expect(row).toContainText('Msasa Depot (5)');
  await expect(row).toContainText('Gokwe Energy Centre (7)');
  await expect(row).toContainText('12');
});

test('a site manager records their own site\'s training, which waits for the SHE team to verify it', async ({ page }) => {
  let sent = null;
  let list = [];
  const saved = { id: 9, site_id: 1, user_id: 3, training_module: 'Site induction', personnel: 'Tariro Dube, Kuda Ncube',
    trainer_name: 'Tendai Moyo', trained_employees: 2, total_employees: 2, date: '2026-10-14T00:00:00', type: null,
    comments: null, document_name: 'induction.pdf', document_type: 'application/pdf', document_size: 100, has_document: true,
    document_viewable: true, status: 'submitted', recorded_by_name: 'Tendai Moyo', recorded_by_site: true };
  await mockApi(page, {
    'GET /sites': [{ id: 1, name: 'Msasa Depot' }],
    'POST /trainings/record': (route, req) => { sent = req.postDataBuffer().toString('latin1'); list = [saved]; return route.fulfill(json(201, saved)); },
  });
  await page.route('http://api.test/trainings/', (route) => route.request().method() === 'GET'
    ? route.fulfill(json(200, list)) : route.fallback());
  await signIn(page, { role: 'site_manager', site_id: 1 });
  await page.goto('/trainings?tab=trainings');
  await page.getByRole('button', { name: 'Record a training' }).click();
  const form = page.getByRole('form', { name: 'Record a training' });
  await expect(form).toContainText('the SHE team checks the details and verifies it');
  await expect(form.getByRole('group', { name: /Sites trained/ })).toHaveCount(0);       // only their own site
  await form.getByLabel('Date').fill('2026-10-14');
  await form.getByLabel('Name of training').fill('Site induction');
  await form.getByLabel('Trainer').fill('Tendai Moyo');
  await form.getByLabel('Personnel trained').fill('Tariro Dube, Kuda Ncube');
  await form.getByLabel('Number trained').fill('2');
  await form.getByLabel('Supporting document').setInputFiles({ name: 'induction.pdf', mimeType: 'application/pdf', buffer: PDF });
  await form.getByRole('button', { name: 'Submit training' }).click();

  const row = page.getByRole('region', { name: 'Trainings' }).getByRole('row', { name: /Site induction/ });
  await expect(row).toContainText('Awaiting verification');
  await expect(row).toContainText('Recorded by the site: Tendai Moyo');
  await expect(row.getByRole('button', { name: /Verify/ })).toHaveCount(0);             // only the SHE team verifies
  for (const part of ['name="site_id"\r\n\r\n1', 'name="training_module"\r\n\r\nSite induction',
    'name="trained_employees"\r\n\r\n2', 'filename="induction.pdf"']) expect(sent).toContain(part);
});

test('the SHE team verifies a site\'s training, or sends it back with what to fix', async ({ page }) => {
  const reviews = [];
  const base = { site_id: 1, user_id: 3, personnel: 'New staff', trainer_name: 'Tendai Moyo', trained_employees: 2,
    total_employees: 2, date: '2026-10-14T00:00:00', type: null, comments: null, has_document: true,
    document_name: 'register.pdf', document_viewable: true, recorded_by_name: 'Tendai Moyo', recorded_by_site: true };
  let list = [
    { ...base, id: 11, training_module: 'Site induction', status: 'submitted' },
    { ...base, id: 12, training_module: 'Fire drill', status: 'submitted' },
    { ...base, id: 13, training_module: 'First aid', status: 'verified', recorded_by_site: false, recorded_by_name: 'Rudo Chikore' },
  ];
  await mockApi(page, {
    'GET /sites': [{ id: 1, name: 'Msasa Depot' }],
    'POST /trainings/11/review': (route, req) => {
      reviews.push([11, req.postDataJSON()]);
      list = list.map((t) => (t.id === 11 ? { ...t, status: 'verified', verified_by_name: 'she@x.com' } : t));
      return route.fulfill(json(200, list[0]));
    },
    'POST /trainings/12/review': (route, req) => {
      reviews.push([12, req.postDataJSON()]);
      list = list.map((t) => (t.id === 12 ? { ...t, status: 'returned', review_note: req.postDataJSON().note } : t));
      return route.fulfill(json(200, list[1]));
    },
  });
  await page.route('http://api.test/trainings/', (route) => route.request().method() === 'GET'
    ? route.fulfill(json(200, list)) : route.fallback());
  await signIn(page, { role: 'she_team' });
  await page.goto('/trainings?tab=trainings');
  const trainings = page.getByRole('region', { name: 'Trainings' });

  // the waiting ones can be shown on their own
  await trainings.getByRole('button', { name: 'Awaiting verification (2)' }).click();
  await expect(trainings.getByRole('row', { name: /First aid/ })).toHaveCount(0);
  await trainings.getByRole('button', { name: 'Awaiting verification (2)' }).click();
  await expect(trainings.getByRole('row', { name: /First aid/ })).toContainText('Verified');

  await trainings.getByRole('button', { name: 'Verify Site induction' }).click();
  await expect(trainings.getByRole('row', { name: /Site induction/ })).toContainText('Verified by she@x.com');

  const drill = trainings.getByRole('row', { name: /Fire drill/ });
  await drill.getByRole('button', { name: 'Send Fire drill back to the site' }).click();
  await drill.getByRole('button', { name: 'Send back', exact: true }).click();
  await expect(drill.getByRole('alert')).toContainText('what the site needs to fix');
  await drill.getByLabel('What the site needs to fix').fill('Attach the signed register');
  await drill.getByRole('button', { name: 'Send back', exact: true }).click();
  await expect(drill).toContainText('Sent back to the site');
  await expect(drill).toContainText('Attach the signed register');
  expect(reviews).toEqual([[11, { decision: 'verify' }], [12, { decision: 'return', note: 'Attach the signed register' }]]);
});

test('a site fixes a training the SHE team sent back and resends it', async ({ page }) => {
  let sent = null;
  const returned = { id: 12, site_id: 1, user_id: 3, training_module: 'Fire drill', personnel: 'Forecourt staff',
    trainer_name: 'Tendai Moyo', trained_employees: 6, total_employees: 6, date: '2026-10-13T00:00:00', type: null,
    comments: null, has_document: true, document_name: 'register.pdf', document_viewable: true, status: 'returned',
    review_note: 'Attach the signed register', recorded_by_name: 'Tendai Moyo', recorded_by_site: true };
  let list = [returned];
  await mockApi(page, {
    'GET /sites': [{ id: 1, name: 'Msasa Depot' }],
    'POST /trainings/12/resubmit': (route, req) => {
      sent = req.postDataBuffer().toString('latin1');
      list = [{ ...returned, status: 'submitted', review_note: null, document_name: 'signed.pdf' }];
      return route.fulfill(json(200, list[0]));
    },
  });
  await page.route('http://api.test/trainings/', (route) => route.request().method() === 'GET'
    ? route.fulfill(json(200, list)) : route.fallback());
  await signIn(page, { role: 'site_manager', site_id: 1 });
  await page.goto('/trainings?tab=trainings');
  const row = page.getByRole('region', { name: 'Trainings' }).getByRole('row', { name: /Fire drill/ });
  await expect(row).toContainText('Sent back to the site');
  await expect(row).toContainText('Attach the signed register');
  await row.getByRole('button', { name: 'Fix and resend' }).click();

  const form = page.getByRole('form', { name: 'Fix and resend the training' });
  await expect(form).toContainText('The SHE team asked you to fix: Attach the signed register');
  await expect(form.getByLabel('Name of training')).toHaveValue('Fire drill');
  await expect(form.getByLabel('Number trained')).toHaveValue('6');
  await form.getByLabel(/Supporting document/).setInputFiles({ name: 'signed.pdf', mimeType: 'application/pdf', buffer: PDF });
  await form.getByRole('button', { name: 'Resend to the SHE team' }).click();
  await expect(row).toContainText('Awaiting verification');
  expect(sent).not.toContain('name="site_id"');
  for (const part of ['name="training_module"\r\n\r\nFire drill', 'name="trained_employees"\r\n\r\n6',
    'filename="signed.pdf"']) expect(sent).toContain(part);
});

test('the dashboards show weekly talk completion, and the SHE dashboard filters by region', async ({ page }) => {
  const asked = [];
  await mockApi(page, {
    'GET /sites': [{ id: 1, name: 'Msasa Depot', region: 'Harare' }, { id: 2, name: 'Bulawayo Depot', region: 'Bulawayo' }],
    'GET /dashboard/summary': (route, req) => {
      asked.push(new URL(req.url()).searchParams.get('region') || '');
      return route.fulfill(json(200, { ...dashboardSummary({
        cur: { talks_due: 8, talks_done: 6, talks_rate: 75 }, prev: { talks_rate: 50 },
        sites: [siteRow({ talks_due: 4, talks_done: 3, talks_rate: 75 })] }), regions: ['Bulawayo', 'Harare'] }));
    },
  });
  await signIn(page, { role: 'she_team' });
  const kpi = page.locator('.dash-kpi').filter({ has: page.getByText('SHE talks', { exact: true }) });
  await expect(kpi).toContainText('75%');
  await expect(kpi).toContainText('6 of 8 weeks submitted');
  await expect(kpi).toContainText('+25 pts');
  await page.getByLabel('Region').selectOption('Harare');
  await expect.poll(() => asked.at(-1)).toBe('Harare');
  await expect(page.getByLabel('Site', { exact: true }).locator('option')).toHaveText(['All sites in Harare', 'Msasa Depot']);
});

test('after the deadline the SHE team sees who missed, side by side, and nothing "still to submit"', async ({ page }) => {
  const site = (id, name, managers) => ({ site_id: id, name, region: 'Harare', managers });
  await mockApi(page, {
    'GET /safety-talks/overview': {
      period: 'month', regions: ['Harare'],
      this_week: { week_of: null, open: false, deadline: null, pending: [] },
      totals: { due: 12, done: 9, missed: 3, rate: 75, sites: 3, attendees: 40 },
      sites: [{ ...site(2, 'Borrowdale', ['Rudo Moyo']), due: 4, done: 2, rate: 50, missed_weeks: ['2026-10-12', '2026-10-05'] },
        { ...site(3, 'Avondale', []), due: 4, done: 3, rate: 75, missed_weeks: ['2026-09-28'] }],
      missed: [{ ...site(2, 'Borrowdale', ['Rudo Moyo']), week_of: '2026-10-12' }, { ...site(2, 'Borrowdale', ['Rudo Moyo']), week_of: '2026-10-05' },
        { ...site(3, 'Avondale', []), week_of: '2026-09-28' }],
      talks: [],
    },
  });
  await signIn(page, { role: 'she_team' });
  await page.goto('/trainings');
  const missed = page.getByRole('region', { name: 'Missed talks' });
  await expect(missed).toContainText('2 sites');
  await expect(page.getByRole('region', { name: 'Still to submit' })).toHaveCount(0);
  const cards = missed.locator('li');
  await expect(cards).toHaveCount(2);
  await expect(cards.first()).toContainText('Borrowdale');          // most missed weeks first
  await expect(cards.first()).toContainText('2 missed');
  // the sites sit next to each other, not one under the other
  const [a, b] = await Promise.all([cards.nth(0).boundingBox(), cards.nth(1).boundingBox()]);
  expect(Math.abs(a.y - b.y)).toBeLessThan(2);
  expect(b.x).toBeGreaterThan(a.x);
});
