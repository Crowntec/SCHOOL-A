(async () => {
    const css = (bg) => `background:${bg};color:#fff;padding:3px 8px;border-radius:4px;font-weight:bold`;
    const title = t => console.log(`%c ${t} `, css('#4f46e5'));
    const info = t => console.log(`%c INFO %c ${t}`, css('#0284c7'), '');
    const ok = t => console.log(`%c  OK  %c ${t}`, css('#16a34a'), '');
    const warn = t => console.log(`%c SKIP %c ${t}`, css('#d97706'), '');
    const pause = ms => new Promise(r => setTimeout(r, ms));
    const ask = (msg, def = '') => {
        const a = prompt(msg, def);
        if (a === null) throw new Error('Cancelled by user');
        return a.trim();
    };

    const headers = {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
        'X-CSRF-TOKEN': document.querySelector('meta[name="csrf-token"]')?.content
                        || window.Laravel?.csrfToken
    };
    const getJSON = async (url, options = {}) => {
        const r = await fetch(url, { headers, ...options });
        const text = await r.text();
        if (!r.ok) throw new Error(`${url} returned ${r.status}`);
        try { return JSON.parse(text); }
        catch { throw new Error(`${url} gave an unreadable reply. Refresh and log in again.`); }
    };

    let sent = 0;
    try {
        console.clear();
        title('📘 ATTENDANCE ASSISTANT');

        // 1. Preview or save
        const dryRun = confirm('Preview only (dry run)?\n\nOK = preview\nCancel = save to the portal');

        // 2. Classes
        const data = await getJSON('/attendance/attendance_get_classes');
        const classes = (Array.isArray(data) ? data : Object.values(data).flat())
            .filter(c => c && typeof c === 'object');
        if (!classes.length) throw new Error('No classes returned: ' + JSON.stringify(data));
        title('🏫 AVAILABLE CLASSES');
        console.table(classes);
        const list = classes.map(c => Object.entries(c)
            .filter(([k, v]) => typeof v !== 'object' && !k.endsWith('_at'))
            .map(([k, v]) => `${k}: ${v}`).join(' | ')).join('\n');
        const classId = Number(ask(`Available classes:\n${list}\n\nType the class ID (classDescId):`));
        const known = classes.some(c => Object.entries(c)
            .some(([k, v]) => /id/i.test(k) && Number(v) === classId));
        if (!classId || !known) throw new Error('That ID is not in the class list');

        // 3. Weeks
        const allWeeks = await getJSON('/weekterm');
        const numbers = allWeeks.map(w => w.week_id);
        const min = Math.min(...numbers), max = Math.max(...numbers);
        const from = Number(ask(`Starting week (${min}-${max}):`, String(min)));
        const to = Number(ask(`Ending week (${from}-${max}):`, String(from)));
        if (!Number.isInteger(from) || !Number.isInteger(to) || from < min || to > max || from > to) {
            throw new Error('Invalid week range');
        }

        // 4. Holidays
        const holidays = ask('Holiday dates (marked ABSENT).\nFormat: YYYY-MM-DD, separated by commas\nExample: 2026-10-01, 2026-10-02\nLeave empty if none.')
            .split(',').map(s => s.trim()).filter(Boolean);
        const bad = holidays.filter(d => !/^\d{4}-\d{2}-\d{2}$/.test(d) || isNaN(Date.parse(d)));
        if (bad.length) throw new Error('Wrong date format: ' + bad.join(', '));

        // 5. Build the plan from backend dates
        info('Getting dates from the backend...');
        const today = new Date().toLocaleDateString('en-CA');
        const weeks = allWeeks.filter(w => w.week_id >= from && w.week_id <= to)
            .sort((a, b) => a.week_id - b.week_id);
        const plan = [];
        for (const w of weeks) {
            const backend = await getJSON('/attendance/get-date-range', {
                method: 'POST',
                body: JSON.stringify({ filters: { classDescId: classId, weekId: w.wk_id, date: w.start_date } })
            });
            const inWeek = d => d >= w.start_date && d <= w.end_date;
            if (!Array.isArray(backend) || !backend.length || !backend.every(inWeek)) {
                throw new Error(`Week ${w.week_id}: unexpected date reply ${JSON.stringify(backend)}`);
            }
            const dates = [...new Set([...backend, ...holidays.filter(inWeek)])].sort();
            for (const date of dates) {
                if (date >= today) { warn(`${date} is today or in the future`); continue; }
                plan.push({
                    week: w.week_id,
                    weekId: w.wk_id,
                    date,
                    day: new Date(date + 'T00:00:00Z').toLocaleDateString('en-GB', { weekday: 'long', timeZone: 'UTC' }),
                    mark: holidays.includes(date) ? 'ABSENT (holiday)' : 'PRESENT',
                    status: holidays.includes(date) ? 0 : 1
                });
            }
        }
        const unused = holidays.filter(h => !plan.some(p => p.date === h));
        if (unused.length) warn(`Holidays outside this plan: ${unused.join(', ')}`);

        title(`📋 PLAN: class ID ${classId}, weeks ${from}-${to}`);
        console.table(plan, ['week', 'date', 'day', 'mark']);
        if (!plan.length) return info('Nothing to mark.');
        if (dryRun) return ok('Preview only. Nothing saved.');

        // 6. Final confirmation
        await pause(500);
        const absent = plan.filter(p => !p.status).length;
        const answer = ask(`Class ID ${classId}, weeks ${from}-${to}\n${plan.length - absent} present days, ${absent} holiday days\n\nThis changes the whole class. Type YES to save:`);
        if (answer !== 'YES') return info('Not confirmed. Nothing saved.');

        // 7. Save
        title('🚀 SAVING');
        const total = plan.length * 2;
        for (const p of plan) {
            for (const type of ['morn', 'aft']) {
                const r = await fetch('/attendance/mark_attendance_for_class', {
                    method: 'POST',
                    headers,
                    body: JSON.stringify({ id: '', status: p.status, type, classDescId: classId, weekId: p.weekId, date: p.date })
                });
                const text = (await r.text()).trim();
                if (!r.ok || text.startsWith('<')) throw new Error(`${p.date} ${type} failed (${r.status})`);
                sent++;
                const done = Math.round(sent / total * 20);
                ok(`[${'█'.repeat(done)}${'░'.repeat(20 - done)}] ${sent}/${total}  ${p.date} ${type}  ${p.mark}`);
                await pause(800);
            }
        }
        title(`🏁 FINISHED: ${sent} requests sent. Refresh the page and check.`);
    } catch (e) {
        console.log(`%c STOPPED %c ${e.message} (requests sent: ${sent})`, css('#dc2626'), '');
    }
})();
