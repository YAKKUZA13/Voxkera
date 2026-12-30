import {readFileSync,writeFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
import assert from 'node:assert/strict'
const rows=readFileSync('deployed.ndjson','utf8').trim().split(/\r?\n/).map(x=>JSON.parse(x))
assert.equal(rows.length,20)
const exe=readFileSync('../../../krakSDR_sim/services/iq-ingest/dist/spectrum.exe')
const hash=createHash('sha256').update(exe).digest('hex')
const js=JSON.parse(readFileSync('js-only.json','utf8'))
assert.equal(js.jsFrames,8789)
assert.equal(js.processed,8789)
const output=['# Проверка локальной обработки в krakSDR_sim',
 '',
 'Запущен scripts/start-lab.mjs с отдельными портами для локального теста. Использован scripts/accept-iq.mjs без подмены модулей. Все команды переданы в сервис execution по HTTP, ответы проверены по идентификатору кадра.',
 '',
 'Windows 11 Pro, Intel Core Ultra 9 275HX, Node 26.13.0, scriptc 0.6.0. Синтетический тон, четыре канала CI16 по 16 384 комплексных отсчёта, модель канала 1 Гбит/с, очередь 32. На прогрев отведены две секунды. По окончании каждой серии проверен последний кадр. Эквивалентность спектра отдельно проверяется на тоне, шуме и тишине в native/verify.mjs.',
 '',
 'Два режима используют реальные настройки частоты генератора. Повышенная нагрузка соответствует 3,2768 МГц на канал. При 2,4 МГц номинальная скорость составляет 146,484375 кадра/с. Время завершения очереди включено в расчёт.',
 '',
 '| Повтор | Кадр/с при 200 | За 60 с при 2,4 МГц | Потери за 65 с | Средняя задержка при 2,4 МГц, мс | Пик очереди за 65 с |',
 '|---:|---:|---:|---:|---:|---:|']
const fmt=x=>x.toFixed(2).replace('.',',')
for(let rep=0;rep<10;rep++){
 const [fast,normal]=rows.slice(rep*2,rep*2+2)
 for(const [r,hz,seconds] of [[fast,3276800,5],[normal,2400000,60]]){
   assert.deepEqual([r.rep,r.config.sampleRateHz,r.config.seconds,r.config.samples,r.config.channels,r.config.format,r.mode],
    [rep,hz,seconds,16384,4,'ci16le','local'])
   assert(r.pass && !r.errors && !r.queueDrops && !r.linkDrops && !r.gaps && !r.jsFrames)
   assert.equal(r.inFlight,0)
   assert.equal(r.scriptcFrames,Math.floor(hz*seconds/16384))
   for(const stage of ['observation','candidate','sen','det','decision','execution']) assert.equal(r.stages[stage].count,r.scriptcFrames)
   assert.equal(r.processed,r.scriptcFrames)
 }
 assert(fast.processedFps>=146.5)
 output.push('| '+[rep+1,fmt(fast.processedFps),normal.processed,0,fmt(normal.latencyMs),Math.max(normal.highWater,fast.highWater)].join(' | ')+' |')
}
const a=rows.filter(x=>x.config.seconds===5).map(x=>x.processedFps).sort((a,b)=>a-b)
output.push('','Всего через scriptc прошли '+rows.reduce((s,x)=>s+x.scriptcFrames,0)+' кадров. Минимальная скорость при повышенной подаче составила '+fmt(a[0])+', медиана '+fmt((a[4]+a[5])/2)+' кадра/с.',
 '','Дополнительная минутная проверка с IQ_ENGINE=js прошла без потерь, '+js.processed+' кадров. Это одиночная проверка резервного режима. Она и часть тестов проекта выполнялись параллельно с приёмочной серией.',
 '','SHA-256 установленного EXE на момент проверки — '+hash+'.','',
 '[Измерения приложения](deployed.ndjson) · [Резервный режим](js-only.json) · [Описание экспериментов](STUDY.md).')
writeFileSync('DEPLOYED.md',output.join('\n')+'\n')
