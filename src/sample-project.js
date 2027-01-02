'use strict';

const fs = require('fs');
const path = require('path');
const project = require('./project');

function createSampleProject(parentDir, { lang = 'ru' } = {}) {
  const en = lang === 'en';
  const baseName = en ? 'Welcome to Kabinet' : 'Знакомство с Кабинетом';
  fs.mkdirSync(parentDir, { recursive: true });
  let dir = path.join(parentDir, baseName);
  for (let i = 2; fs.existsSync(dir); i += 1) {
    dir = path.join(parentDir, `${baseName} ${i}`);
  }
  const proj = project.createProject(dir, baseName, { mode: 'novel' });
  const chId = proj.chapters[0].id;

  if (en) {
    project.renameChapter(dir, chId, 'Opening Scene');
    project.writeChapter(dir, chId, [
      'Rain tapped steadily against the tall windows of the Old Lighthouse. Alexey set a brass kettle on the stove and opened the leather notebook he had kept since autumn.',
      'Try clicking the underlined names above — Kabinet automatically links characters and places in your manuscript to their cards in the left panel. On the right you can keep synopses, chapter notes, comments, and standalone notes.',
      'Open the chapter board by clicking the project title at the top left, start a timed writing challenge from the bottom bar, or try distraction-free mode. Everything is saved automatically to plain files on your device.',
    ].join('\n\n'));
    project.writeChapterMeta(dir, chId, {
      synopsis: 'Alexey arrives at the Old Lighthouse and begins writing down the events of the autumn.',
      notes: 'You can keep quick chapter reminders here — they never get exported into the final book.',
    });
    const ch = project.addItem(dir, 'character', null);
    project.renameItem(dir, 'character', ch.id, 'Alexey');
    project.writeItem(dir, 'character', ch.id, JSON.stringify({
      short: 'Former cartographer who spends the winter tending the Old Lighthouse.',
      aliases: ['Alex'],
      protagonist: true,
      fields: [
        { name: 'Character', value: 'Observant, calm, keeps detailed journals.' },
        { name: 'Goals and fears', value: 'Finish the coastal chronicle before the spring storms.' },
      ],
    }));
    const pl = project.addItem(dir, 'place', null);
    project.renameItem(dir, 'place', pl.id, 'Old Lighthouse');
    project.writeItem(dir, 'place', pl.id, JSON.stringify({
      short: 'A stone tower on the northern cape overlooking the bay.',
      aliases: ['Lighthouse'],
      fields: [
        { name: 'Atmosphere', value: 'Smell of salt, warm lamp light, creaking wooden stairs.' },
      ],
    }));
    project.addNoteGroup(dir, 'Plot');
    const nt = project.addItem(dir, 'note', null, 'Plot');
    project.renameItem(dir, 'note', nt.id, 'Ending Ideas');
    project.writeItem(dir, 'note', nt.id, 'In the final chapter the lantern is lit again during the first clear night of spring.');
  } else {
    project.renameChapter(dir, chId, 'Первая сцена');
    project.writeChapter(dir, chId, [
      'Дождь ровно стучал по высоким стёклам, когда Алексей поставил на плиту медный чайник и раскрыл тетрадь. За окном в тумане угадывался Старый маяк — единственная точка на мысу, где ещё держался тёплый свет.',
      'Нажмите на подчёркнутые имена в тексте: Кабинет сам находит упоминания персонажей и мест и связывает их с карточками в левой панели. Справа можно вести синопсис, заметки к главе, комментарии и отдельные заметки по группам.',
      'Нажмите на название проекта в левом верхнем углу, чтобы открыть доску глав со стикерами, или запустите режим вызова в нижней строке. Все тексты автоматически сохраняются в обычные файлы на вашем устройстве.',
    ].join('\n\n'));
    project.writeChapterMeta(dir, chId, {
      synopsis: 'Алексей устраивается на мысу у Старого маяка и открывает тетрадь с записями.',
      notes: 'Здесь удобно держать короткие пометки к главе — в экспорт книги они не попадают.',
    });
    const ch = project.addItem(dir, 'character', null);
    project.renameItem(dir, 'character', ch.id, 'Алексей');
    project.writeItem(dir, 'character', ch.id, JSON.stringify({
      short: 'Бывший картограф, приехавший перезимовать на северный мыс.',
      aliases: ['Алёша'],
      protagonist: true,
      fields: [
        { name: 'Характер', value: 'Наблюдательный, спокойный, привык записывать всё в тетрадь.' },
        { name: 'Цели и страхи', value: 'Успеть дописать хронику побережья до весенних штормов.' },
      ],
    }));
    const pl = project.addItem(dir, 'place', null);
    project.renameItem(dir, 'place', pl.id, 'Старый маяк');
    project.writeItem(dir, 'place', pl.id, JSON.stringify({
      short: 'Каменная башня на скалистом мысу над заливом.',
      aliases: ['Маяк'],
      fields: [
        { name: 'Атмосфера', value: 'Запах соли, тихий гул ветра и тёплый свет керосиновой лампы.' },
      ],
    }));
    project.addNoteGroup(dir, 'Замысел');
    const nt = project.addItem(dir, 'note', null, 'Замысел');
    project.renameItem(dir, 'note', nt.id, 'Идеи к финалу');
    project.writeItem(dir, 'note', nt.id, 'В финальной главе фонарь на башне снова зажигается в первую ясную весеннюю ночь.');
  }

  return { dir, project: project.openProject(dir) };
}

module.exports = { createSampleProject };
