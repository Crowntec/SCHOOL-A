(async () => {
    const css = bg => `background:${bg};color:#fff;padding:3px 8px;border-radius:4px;font-weight:bold`;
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
    const request = (url, options = {}) =>
        fetch(url, { headers, signal: AbortSignal.timeout(20000), ...options });
    const getJSON = async (url, body) => {
        const r = await request(url, body ? { method: 'POST', body: JSON.stringify(body) } : {});
        const text = await r.text();
        if (!r.ok) throw new Error(`${url} returned ${r.status}`);
        try { return JSON.parse(text); }
        catch { throw new Error(`${url} gave an unreadable reply`); }
    };

    let sent = 0;
    try {
        console.clear();
        title('📘 ATTENDANCE ASSISTANT');
        const dryRun = confirm('Preview only (dry run)?\n\nOK = preview\nCancel = save');

        // Classes
        const data = await getJSON('/attendance/attendance_get_classes');
        const classes = Array.isArray(data) ? data : Object.values(data).flat();
        console.table(classes, ['class_description_id', 'class_name', 'arm_name']);
        const list = classes.map(c => `${c.class_description_id} → ${c.class_name} (arm ${c.arm_name})`).join('\n');
        const ids = [...new Set(ask(`${list}\n\nType class IDs separated by commas (e.g. 1,2,3):`)
            .split(',').map(s => s.trim()).filter(Boolean).map(Number))];
        const selected = ids.map(id => classes.find(c => Number(c.class_description_id) === id));
        if (!ids.length || selected.includes(undefined)) throw new Error('One or more class IDs are not in the list');

        // Weeks
        const allWeeks = await getJSON('/weekterm');
        const numbers = allWeeks.map(w => w.week_id);
        const min = Math.min(...numbers), max = Math.max(...numbers);
        const from = Number(ask(`Starting week (${min}-${max}):`, String(min)));
        const to = Number(ask(`Ending week (${from}-${max}):`, String(from)));
        if (!Number.isInteger(from) || !Number.isInteger(to) || from < min || to > max || from > to) {
            throw new Error('Invalid week range');
        }
        const weeks = allWeeks.filter(w => w.week_id >= from && w.week_id <= to)
            .sort((a, b) => a.week_id - b.week_id);

        // Holidays
        const holidays = ask('Holiday dates (marked ABSENT).\nFormat: YYYY-MM-DD, comma separated\nExample: 2026-10-01\nLeave empty if none.')
            .split(',').map(s => s.trim()).filter(Boolean);
        const bad = holidays.filter(d => !/^\d{4}-\d{2}-\d{2}$/.test(d) || isNaN(Date.parse(d)));
        if (bad.length) throw new Error('Wrong date format: ' + bad.join(', '));
        const today = new Date().toLocaleDateString('en-CA');

        // Loop through the selected classes
        for (const c of selected) {
            const classId = Number(c.class_description_id);
            const name = `${c.class_name} arm ${c.arm_name} (ID ${classId})`;
            title(`🏫 ${name}`);
            const plan = [];

            for (const w of weeks) {
                info(`Reading week ${w.week_id}...`);
                const filters = { classDescId: classId, weekId: w.wk_id, date: w.start_date };
                const backend = await getJSON('/attendance/get-date-range', { filters });
                const inWeek = d => d >= w.start_date && d <= w.end_date;
                if (!Array.isArray(backend) || !backend.length || !backend.every(inWeek)) {
                    throw new Error(`Week ${w.week_id}: unexpected date reply`);
                }
                const register = await getJSON('/attendance/get_students', { filters });
                const records = Object.values(register).flat();

                for (const date of [...new Set([...backend, ...holidays.filter(inWeek)])].sort()) {
                    if (date >= today) continue;
                    const status = holidays.includes(date) ? 0 : 1;
                    for (const [type, key] of [['morn', 'morning'], ['aft', 'afternoon']]) {
                        const hasAbsence = records.some(r => {
                            if (r.date !== date) return false;
                            const v = JSON.parse(r.content || '{}')[key]?.is_present;
                            return v !== null && v !== undefined && Number(v) === 0;
                        });
                        if (status === 1 && hasAbsence) {
                            warn(`${date} ${key}: has recorded absence, left unchanged`);
                            continue;
                        }
                        plan.push({ week: w.week_id, weekId: w.wk_id, date, type, status,
                                    mark: status ? 'PRESENT' : 'ABSENT (holiday)' });
                    }
                }
            }

            console.table(plan, ['week', 'date', 'type', 'mark']);
            if (dryRun || !plan.length) { ok(`${name}: nothing saved`); continue; }

            await pause(500);
            const answer = ask(`${name}\n${plan.length} sessions in weeks ${from}-${to}.\n\nDoes this match the class register?\nType YES to save, anything else to skip:`);
            if (answer !== 'YES') { warn(`${name} skipped`); continue; }

            let count = 0;
            for (const p of plan) {
                const r = await request('/attendance/mark_attendance_for_class', {
                    method: 'POST',
                    body: JSON.stringify({ id: '', status: p.status, type: p.type,
                                           classDescId: classId, weekId: p.weekId, date: p.date })
                });
                const text = (await r.text()).trim();
                if (!r.ok || text.startsWith('<')) throw new Error(`${name} ${p.date} ${p.type} failed (${r.status})`);
                sent++; count++;
                ok(`${count}/${plan.length}  ${p.date} ${p.type}  ${p.mark}`);
                await pause(800);
            }
        }
        title(dryRun ? '🏁 PREVIEW COMPLETE. Nothing saved.' : `🏁 FINISHED: ${sent} requests sent`);
    } catch (e) {
        console.log(`%c STOPPED %c ${e.message} (requests confirmed: ${sent})`, css('#dc2626'), '');
    }
})();
