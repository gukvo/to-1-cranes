/* ТО‑1 PDF renderer. Coordinates are in points; first-page grid follows the source A4 card. */
(() => {
  'use strict';
  const fontBase = new URL('./vendor/', document.currentScript.src);
  const fontFaces = [
    ['LiberationSans-Regular.ttf', 'normal'],
    ['LiberationSans-Bold.ttf', 'bold']
  ];
  let fontsPromise;
  async function loadFonts() {
    if (!fontsPromise) fontsPromise = Promise.all(fontFaces.map(async ([name, style]) => {
      const response = await fetch(new URL(name, fontBase));
      if (!response.ok) throw new Error('Не удалось загрузить шрифт PDF.');
      const bytes = new Uint8Array(await response.arrayBuffer());
      let raw = '';
      for (let offset = 0; offset < bytes.length; offset += 8192) {
        raw += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
      }
      return [name, style, btoa(raw)];
    })).catch(error => { fontsPromise = undefined; throw error; });
    return fontsPromise;
  }
  const neat = value => String(value ?? '').replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').replace(/\t/g, '    ');
  const dateText = date => /^(\d{4})-(\d{2})-(\d{2})$/.test(date || '') ?
    `${date.slice(8)}.${date.slice(5,7)}.${date.slice(0,4)}` : neat(date);
  const WAIT = () => new Promise(resolve => setTimeout(resolve, 0));

  async function imageBytes(blob, kind) {
    if (!(blob instanceof Blob) || !blob.size) throw new Error(`Не найдено изображение: ${kind}.`);
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const format = bytes[0] === 0xff && bytes[1] === 0xd8 ? 'JPEG' :
      bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 ? 'PNG' : null;
    if (!format) throw new Error(`Неподдерживаемый формат изображения: ${kind}. Требуется JPEG или PNG.`);
    return [bytes, format];
  }

  window.makeReportPDF = async function makeReportPDF(report, { draft = false, onProgress = () => {} } = {}) {
    if (typeof window.jspdf?.jsPDF !== 'function') throw new Error('Не загружен модуль PDF.');
    const title = window.TO1_CRANES?.[report?.crane];
    const tasks = window.TO1_TASKS;
    if (!title || tasks?.length !== 8 || report.items?.length !== 8) {
      throw new Error('Не удалось определить карту ТО.');
    }
    const fields = report.fields || {};
    const jsPDF = window.jspdf.jsPDF;
    const doc = new jsPDF({ orientation: 'landscape', format: 'a4', unit: 'pt', compress: true, putOnlyUsedFonts: true });
    const width = doc.internal.pageSize.getWidth();
    const height = doc.internal.pageSize.getHeight();
    const left = 25, column2 = 210, column3 = 552, right = width - 25;
    const head = 66, content = 94, last = 496, end = 539;
    const lineHeight = 13;
    const oneLine = value => neat(value).replace(/\s+/gu, ' ').trim();
    const reportDate = oneLine(dateText(fields.date)) || 'не указана';
    const inventory = oneLine(fields.number) || 'не указан';
    const reference = oneLine(report.id) || 'не указан';
    const revision = Number.isSafeInteger(report.revision) && report.revision > 0 ? report.revision : 1;
    await WAIT();
    onProgress('Подготовка формы PDF…');
    for (const [filename, style, base64] of await loadFonts()) {
      doc.addFileToVFS(filename, base64);
      doc.addFont(filename, 'TO1', style, 'Identity-H');
    }
    doc.setProperties({ title: `Карта ТО-1. ${title}`, subject: draft ? 'Черновик' : 'Техническое обслуживание', creator: 'ТО-1 Краны' });
    function type(size = 10, style = 'normal', color = [25, 30, 33]) {
      doc.setFont('TO1', style).setFontSize(size).setTextColor(...color);
    }
    function draw(value, x, y, opts) {
      if (value) doc.text(value, x, y, opts);
    }
    // Token wrapping retains hard breaks and does not let a very long single word cross a column.
    function wrap(value, maxWidth, size = 10, style = 'normal') {
      type(size, style);
      const output = [];
      for (const hardLine of neat(value).split('\n')) {
        if (!hardLine) { output.push(''); continue; }
        let line = '';
        for (const word of hardLine.split(/\s+/).filter(Boolean)) {
          const join = line ? line + ' ' + word : word;
          if (doc.getTextWidth(join) <= maxWidth) { line = join; continue; }
          if (line) { output.push(line); line = ''; }
          if (doc.getTextWidth(word) <= maxWidth) { line = word; continue; }
          for (const char of word) {
            if (line && doc.getTextWidth(line + char) > maxWidth) { output.push(line); line = ''; }
            line += char;
          }
        }
        output.push(line);
      }
      return output.length ? output : [''];
    }
    function drawLines(lines, x, y, { size = 10, style = 'normal', line = lineHeight } = {}) {
      type(size, style);
      lines.forEach((text, i) => draw(text, x, y + i * line));
    }
    function outline(x, y, w, h) { doc.setDrawColor(75, 77, 79).setLineWidth(0.58).rect(x, y, w, h); }
    function rule(x1, y1, x2, y2) { doc.setDrawColor(75, 77, 79).setLineWidth(0.58).line(x1, y1, x2, y2); }
    function pageHeading(heading) {
      type(14, 'bold');
      draw(heading, width / 2, 37, { align: 'center' });
      if (draft) {
        type(11, 'bold', [135, 20, 30]);
        draw('ЧЕРНОВИК', right, 37, { align: 'right' });
      }
    }
    // An appendix can be printed or shared on its own. Identify its source ТО
    // without making long inventory fields overlap the page header.
    function appendixIdentity() {
      const label = 'Инв. №: ';
      const suffix = '… [см. реквизиты]';
      // Keep the date visible even if the inventory field contains a very long value.
      const date = `Дата проверки: ${reportDate}`;
      type(9);
      const available = right - left - doc.getTextWidth(date) - 16;
      let serial = inventory;
      if (doc.getTextWidth(label + serial) > available) {
        serial = '';
        for (const glyph of inventory) {
          if (doc.getTextWidth(label + serial + glyph + suffix) > available) break;
          serial += glyph;
        }
        serial += suffix;
      }
      draw(label + serial, left, 55);
      draw(date, right, 55, { align: 'right' });
    }
    function foot() {
      const standard = 'Проект бланка: перечень и периодичность сверить с РЭ изготовителя и утверждённым регламентом конкретного крана.\n' +
        'Работы — по безопасной процедуре; итог по факту. ТО не заменяет техническое освидетельствование. Подписи — лично.';
      const remark = typeof window.TO1_FOOT === 'string' && window.TO1_FOOT.trim() ? window.TO1_FOOT : standard;
      drawLines(wrap(remark, right - left, 8), left, 553, { size: 8, line: 13 });
    }
    async function placeImage(blob, x, y, w, h, alias, kind) {
      const [bytes, format] = await imageBytes(blob, kind);
      const info = doc.getImageProperties(bytes);
      if (!(info.width > 0 && info.height > 0)) throw new Error(`Некорректный размер изображения: ${kind}.`);
      const scale = Math.min(w / info.width, h / info.height);
      const iw = scale * info.width, ih = scale * info.height;
      doc.addImage(bytes, format, x + (w - iw) / 2, y + (h - ih) / 2, iw, ih, alias, 'FAST');
    }
    const extensions = [];
    function inCell(value, x, y, w, maxLines, label, size = 10) {
      const lines = wrap(value, w, size);
      if (lines.length > maxLines) {
        drawLines(lines.slice(0, maxLines - 1).concat(['[см. продолжение]']), x, y, { size });
        extensions.push({ name: label, lines: wrap(value, right - column3 - 14) });
      } else drawLines(lines, x, y, { size });
    }
    pageHeading(`КАРТА ТО-1. ${title}`);
    inCell(`Инвентарный / заводской №: ${neat(fields.number)}`, left, 58, 343, 1, 'Инвентарный / заводской №', 9);
    inCell(`Участок: ${neat(fields.area)}`, 382, 58, right - 382, 1, 'Участок', 9);
    outline(left, head, right - left, end - head);
    rule(column2, head, column2, last); rule(column3, head, column3, last);
    rule(left, content, right, content);
    type(10, 'bold');
    draw('Дата проверки', left + 7, 85);
    draw('Перечень работ', column2 + 7, 85);
    draw('Замечания, выявленные при ТО', column3 + 7, 85);
    rule(left, 126, column2, 126); rule(left, 309, column2, 309);
    inCell(dateText(fields.date), left + 7, 113, column2 - left - 14, 1, 'Дата проверки');
    for (const index of [0,1]) {
      const offset = index * 183, who = index + 1;
      type(10, 'bold');
      draw(`Электромеханик № ${who}`, left + 7, 143 + offset);
      for (const [key, label, y] of [['surname', 'Фамилия', 160], ['name', 'Имя', 199], ['patronymic', 'Отчество', 238]]) {
        type(9);
        draw(label, left + 7, y + offset);
        inCell(fields[key + who], left + 7, y + 14 + offset, column2 - left - 14, 2, `Электромеханик № ${who}. ${label}`);
      }
      type(9);
      draw('Подпись', left + 7, 277 + offset);
      const signature = report.signatures?.[index];
      if (signature) await placeImage(signature, left + 10, 277 + offset, column2 - left - 20, 19, `signature-${who}`, `подпись № ${who}`);
      rule(left + 10, 297 + offset, column2 - 10, 297 + offset);
    }
    const rowEnds = [146, 192, 246, 295, 355, 403, 451, last];
    let top = content;
    for (let i = 0; i < rowEnds.length; i++) {
      const item = report.items[i];
      const bottom = rowEnds[i];
      // Column heights and operation text are from the corresponding source card.
      drawLines(wrap(`${i + 1}. ${tasks[i]}`, column3 - column2 - 14), column2 + 7, top + 18);
      const annotation = [
        neat(item.status),
        neat(item.note),
        item.photos?.length ? `Фото: ${item.photos.length} (см. приложение)` : ''
      ].filter(Boolean).join('\n');
      const lines = wrap(annotation, right - column3 - 14);
      const capacity = Math.floor((bottom - top - 9) / lineHeight);
      if (lines.length > capacity) {
        const fitted = Math.max(0, capacity - 1);
        drawLines(lines.slice(0, fitted).concat(['[см. продолжение]']), column3 + 7, top + 17);
        extensions.push({ operation: i + 1, name: tasks[i], lines: lines.slice(fitted) });
      } else drawLines(lines, column3 + 7, top + 17);
      if (bottom < last) rule(column2, bottom, right, bottom);
      top = bottom;
    }
    rule(left, last, right, last);
    type(10, 'bold');
    draw('Итог ТО-1:', left + 7, 514);
    inCell(report.result, left + 78, 514, right - left - 85, 2, 'Итог ТО-1');
    foot();

    function appendix(n) {
      doc.addPage();
      pageHeading(`КАРТА ТО-1. ${title} — продолжение ${n}`);
      appendixIdentity();
      outline(left, head, right - left, 26);
      rule(column2, head, column2, head + 26);
      rule(column3, head, column3, head + 26);
      type(10, 'bold');
      draw('Раздел', left + 7, 84); draw('Перечень работ / поле', column2 + 7, 84);
      draw('Продолжение записи', column3 + 7, 84);
      return head + 26;
    }
    if (extensions.length) {
      let cursor = appendix(1), number = 1;
      for (const extender of extensions) {
        const id = extender.operation ? `Операция № ${extender.operation}` : 'Реквизиты / итог';
        const nameLines = wrap(extender.name, column3 - column2 - 14);
        const minHeight = Math.max(32, 16 + nameLines.length * lineHeight);
        let position = 0;
        while (position < extender.lines.length) {
          if (cursor + minHeight > end) cursor = appendix(++number);
          const capacity = Math.floor((end - cursor - 16) / lineHeight);
          const part = extender.lines.slice(position, position + capacity);
          const row = Math.max(minHeight, 16 + part.length * lineHeight);
          outline(left, cursor, right - left, row);
          rule(column2, cursor, column2, cursor + row);
          rule(column3, cursor, column3, cursor + row);
          drawLines([id, ...(position ? ['(продолжение)'] : [])], left + 7, cursor + 16);
          drawLines(nameLines, column2 + 7, cursor + 16);
          drawLines(part, column3 + 7, cursor + 16);
          position += part.length;
          cursor += row;
        }
      }
      foot();
    }

    const count = report.items.reduce((total, item) => total + (item.photos?.length || 0), 0);
    let copied = 0;
    for (const [operation, item] of report.items.entries()) {
      for (const [photo, entry] of (item.photos || []).entries()) {
        onProgress(`Фотоотчёт: ${copied + 1} из ${count}…`);
        await WAIT();
        doc.addPage();
        pageHeading(`ПРИЛОЖЕНИЕ. ФОТООТЧЁТ — ${title}`);
        appendixIdentity();
        type(11, 'bold');
        draw(`Операция № ${operation + 1}, фото № ${photo + 1} (всего в отчёте: ${count})`, left, 76);
        const task = wrap(tasks[operation], right - left);
        drawLines(task, left, 95);
        const imageY = 104 + task.length * lineHeight;
        await placeImage(entry.blob, left, imageY, right - left, end - imageY, `photo-${copied}`, `операция ${operation + 1}, фото ${photo + 1}`);
        copied++;
      }
    }
    const pages = doc.getNumberOfPages();
    for (let page = 1; page <= pages; page++) {
      doc.setPage(page);
      const pageNumber = `Страница ${page} из ${pages}`;
      const reportLine = `ID отчёта: ${reference}   Ревизия ${revision}`;
      type(8);
      const idWidth = right - left - doc.getTextWidth(pageNumber) - 16;
      const fullWidth = doc.getTextWidth(reportLine);
      type(Math.min(8, 8 * idWidth / fullWidth));
      draw(reportLine, left, height - 16);
      type(8);
      draw(pageNumber, right, height - 16, { align: 'right' });
    }
    onProgress('Сохранение файла PDF…');
    await WAIT();
    return doc.output('blob');
  };
})();
