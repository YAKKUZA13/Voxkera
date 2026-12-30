import {readSync,writeSync} from "node:fs"
function main(){
 const b=Buffer.alloc(524288)
 for(let phase=0;phase<3;phase++){
   const size=phase===0?8:phase===1?131072:524288
   for(let i=0;i<240;i++){
     let n=0
     while(n<size){
       const got=readSync(0,b,n,size-n,null)
       if(!got) throw Error("EOF")
       n+=got
     }
     let sent=0
     while(sent<size) sent+=writeSync(1,b,sent,size-sent)
   }
 }
}
main()
