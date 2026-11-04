import {isDeepStrictEqual} from 'node:util';
export function assertResumeEnvironment(previous,current){
 for(const key of ['node','os','arch','cpu','logicalCpus','browser','backend','harnessSha256','compilerIdentity','repetitions','renderer','timerQuery']){
  if(!Object.hasOwn(previous,key)||!Object.hasOwn(current,key)||!isDeepStrictEqual(previous[key],current[key]))throw new Error(`Resume environment differs at ${key}; use a new evidence tag`);
 }
}
