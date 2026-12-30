#include <stdint.h>
#include <stddef.h>
#include <string.h>
extern void rf_init(void);
extern void rf_collect(void);
extern void rf_power(const uint8_t*,size_t,const uint8_t**,size_t*);
__declspec(dllexport) void init(void){rf_init();}
__declspec(dllexport) size_t spectrum(const uint8_t* src,size_t n,uint8_t* dst){
 const uint8_t* result=0;
 size_t size=0;
 rf_power(src,n,&result,&size);
 if(size==n/4) memcpy(dst,result,size);
 rf_collect();
 return size;
}
