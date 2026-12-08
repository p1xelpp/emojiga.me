#ifdef _WIN32
#define WIN32_LEAN_AND_MEAN
#define NOGDI
#define NOUSER
#include <winsock2.h>
#include <ws2tcpip.h>
#include "raylib.h"
#else
#define _POSIX_C_SOURCE 200112L
#include <unistd.h>
#include <fcntl.h>
#include <sys/socket.h>
#include <netdb.h>
#include <sys/types.h>
#include "raylib.h"
#endif
#include "raymath.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <math.h>
#include <errno.h>
#include <stdint.h>
#include <limits.h>

#ifdef _WIN32
typedef SOCKET NetSocket;
static NetSocket netInvalidSocket(void){return INVALID_SOCKET;}
static int netSocketValid(NetSocket s){return s!=INVALID_SOCKET;}
static int netStartup(void){WSADATA data;return WSAStartup(MAKEWORD(2,2),&data)==0;}
static void netCleanup(void){WSACleanup();}
static void netClose(NetSocket s){closesocket(s);}
static int netConnect(NetSocket s,const struct sockaddr *a,size_t len){return connect(s,a,(int)len);}
static void netPrepareSocket(NetSocket s){(void)s;}
static int64_t netSendBytes(NetSocket s,const char *p,size_t n){int count=n>(size_t)INT_MAX?INT_MAX:(int)n;return send(s,p,count,0);}
static int64_t netRecvBytes(NetSocket s,char *p,size_t n){int count=n>(size_t)INT_MAX?INT_MAX:(int)n;return recv(s,p,count,0);}
static int netSetNonblocking(NetSocket s){u_long mode=1;return ioctlsocket(s,FIONBIO,&mode)==0;}
static int netWouldBlock(void){int e=WSAGetLastError();return e==WSAEWOULDBLOCK||e==WSAEINPROGRESS;}
static void netShutdown(NetSocket s){shutdown(s,SD_BOTH);}
#else
typedef int NetSocket;
static NetSocket netInvalidSocket(void){return -1;}
static int netSocketValid(NetSocket s){return s>=0;}
static int netStartup(void){return 1;}
static void netCleanup(void){}
static void netClose(NetSocket s){close(s);}
static int netConnect(NetSocket s,const struct sockaddr *a,size_t len){return connect(s,a,(socklen_t)len);}
static void netPrepareSocket(NetSocket s){
#ifdef SO_NOSIGPIPE
    int yes=1;setsockopt(s,SOL_SOCKET,SO_NOSIGPIPE,&yes,sizeof yes);
#else
    (void)s;
#endif
}
static int64_t netSendBytes(NetSocket s,const char *p,size_t n){
#ifdef MSG_NOSIGNAL
    return send(s,p,n,MSG_NOSIGNAL);
#else
    return send(s,p,n,0);
#endif
}
static int64_t netRecvBytes(NetSocket s,char *p,size_t n){return recv(s,p,n,0);}
static int netSetNonblocking(NetSocket s){int flags=fcntl(s,F_GETFL,0);return flags>=0&&fcntl(s,F_SETFL,flags|O_NONBLOCK)==0;}
static int netWouldBlock(void){return errno==EAGAIN||errno==EWOULDBLOCK||errno==EINPROGRESS;}
static void netShutdown(NetSocket s){shutdown(s,SHUT_RDWR);}
#endif

/* Emoji Game C port. World and asset paths are relative to this directory. */
#define MAX_BLOCKS 24000
#define MAX_SHOTS 128
#define CHEST_COUNT 12
#define PI_F 3.14159265358979323846f
#define PLAYER_MODEL_FLOOR_OFFSET (1.3111f*0.75f)
typedef struct { Vector3 p; int tex; } Block;
typedef struct { Vector3 p, v; int type, active; float age; char owner[48]; } Shot;
typedef struct { Vector3 p; int open; float timer; } Chest;
typedef struct { char id[48]; Vector3 p,target; float yaw; int active; } Remote;
static Block blocks[MAX_BLOCKS]; static int blockCount;
static Shot shots[MAX_SHOTS];
static Chest chests[CHEST_COUNT];
static Remote remotes[32]; static int remoteCount;
static NetSocket netfd=(NetSocket)-1;static int netConnected, cometAvailable=1, matchOver, deathSent;
static char playerId[48]="local", netRx[2*1024*1024]; static size_t netRxLen;
static float netPositionTimer;
static const char *names[]={"ice","fire","moai","sob","knockback","bomb","comet"};
static const int speeds[]={15,15,8,16,13,12,18};
static const float gravities[]={18,18,32,18,18,24,24};
static const int weights[]={40,25,15,10,6,3,1};
static const int qmin[]={3,2,2,1,1,1,1}, qmax[]={6,4,3,2,2,1,1};
static Texture2D icons[7], blockTex[3], skyTex;
static Model blockModels[3];
static Model playerModel, chestModel; static Texture2D playerTex, chestTex;
static Camera3D camera;
static int ammo[7]={0}, selected, health=100, alive=1;
static float yaw=0, pitch=0, verticalVelocity=0, cooldown=0, bannerTimer=0;
static float burn=0,burnTick=0,freeze=0,waterTick=0,flood=0,flash=0;
static Vector3 knockbackVelocity={0};
static char banner[256]="Find a loot chest and collect emojis!  [E]";
static char status[256]="WASD move  |  Space jump  |  Mouse look / throw  |  E chest  |  1-7 select";
static int chatOpen,chatLineCount;static char chatInput[181]="",chatLines[6][256];
static const Vector3 chestPositions[CHEST_COUNT]={{0,0,8},{0,0,-8},{8,0,0},{-8,0,0},{14,0,14},{-14,0,14},{14,0,-14},{-14,0,-14},{18,0,0},{-18,0,0},{0,0,18},{0,0,-18}};
static int jsonNum(const char *s,const char *key,float *v);
static void remoteUpdate(const char *id,Vector3 p,float ry,int create);
static void tell(const char *s);

static int textureIndex(const char *s){if(!strcmp(s,"gray_cube"))return 0;if(!strcmp(s,"green_cube"))return 1;return 2;}
/* Small reader for the project's fixed version-1 JSON block format. */
static void loadWorld(void){
    FILE *f=fopen("world.json","rb"); if(!f){strcpy(status,"world.json missing; using empty arena");return;}
    fseek(f,0,SEEK_END); long n=ftell(f);rewind(f);char *s=malloc((size_t)n+1);if(!s){fclose(f);return;}fread(s,1,(size_t)n,f);s[n]=0;fclose(f);
    char *p=strstr(s,"\"blocks\""); if(!p){free(s);return;} p=strchr(p,'['); if(!p){free(s);return;} p++;
    while(*p && blockCount<MAX_BLOCKS){char *entry=strstr(p,"\"position\"");if(!entry)break;char *br=strchr(entry,'[');if(!br)break;float x,y,z;if(sscanf(br+1," %f , %f , %f",&x,&y,&z)!=3)break;
        char *end=strchr(br,']');if(!end)break;char texName[48]="white_cube";char *t=strstr(end,"\"texture\"");char *next=strchr(end,'}');if(t&&(!next||t<next)){char *q=strchr(t,':');if(q){q++;while(*q==' '||*q=='\"')q++;int i=0;while(*q&&*q!='\"'&&i<47)texName[i++]=*q++;texName[i]=0;}}
        blocks[blockCount++]=(Block){{x,y,z},textureIndex(texName)};p=end+1;
    } free(s);
}
static int connectHost(const char *host,const char *port){
    struct addrinfo hints={0},*list=NULL;hints.ai_socktype=SOCK_STREAM;hints.ai_family=AF_UNSPEC;
    if(getaddrinfo(host,port,&hints,&list)!=0)return 0;
    NetSocket fd=netInvalidSocket();
    for(struct addrinfo *a=list;a;a=a->ai_next){fd=socket(a->ai_family,a->ai_socktype,a->ai_protocol);if(!netSocketValid(fd))continue;if(netConnect(fd,a->ai_addr,a->ai_addrlen)==0){netPrepareSocket(fd);break;}netClose(fd);fd=netInvalidSocket();}freeaddrinfo(list);if(!netSocketValid(fd))return 0;
    netfd=fd;const char *join="{\"type\":\"join\"}\n";if(netSendBytes(fd,join,strlen(join))<0){netClose(fd);netfd=netInvalidSocket();return 0;}
    size_t n=0;char c;while(n<sizeof(netRx)-1){int64_t got=netRecvBytes(fd,&c,1);if(got<=0){netClose(fd);netfd=netInvalidSocket();return 0;}if(c=='\n')break;netRx[n++]=c;}netRx[n]=0;
    if(!strstr(netRx,"\"type\":\"welcome\"")){fprintf(stderr,"Host rejected join: %.200s\n",netRx);netClose(fd);netfd=netInvalidSocket();return 0;}
    char *id=strstr(netRx,"\"id\":\"");if(id){id+=6;size_t i=0;while(id[i]&&id[i]!='\"'&&i<sizeof(playerId)-1){playerId[i]=id[i];i++;}playerId[i]=0;}
    char *world=strstr(netRx,"\"world\":");if(world){world=strchr(world,'{');if(world){char *end=strstr(world,"\"players\"");if(end){char save=*end;*end=0;char *bp=strstr(world,"\"blocks\"");if(bp){char *q=strchr(bp,'[');q++;while(*q&&blockCount<MAX_BLOCKS){char *e=strstr(q,"\"position\"");if(!e)break;char *ar=strchr(e,'[');float x,y,z;if(!ar||sscanf(ar+1," %f , %f , %f",&x,&y,&z)!=3)break;char *closeb=strchr(ar,']');if(!closeb)break;char tn[48]="white_cube";char *t=strstr(closeb,"\"texture\"");char *obj=strchr(closeb,'}');if(t&&(!obj||t<obj)){char *v=strchr(t,':')+1;while(*v==' '||*v=='\"')v++;int k=0;while(*v&&*v!='\"'&&k<47)tn[k++]=*v++;tn[k]=0;}blocks[blockCount++]=(Block){{x,y,z},textureIndex(tn)};q=closeb+1;}}*end=save;}}}
    char *floodKey=strstr(netRx,"\"flood_remaining\":");if(floodKey)flood=(float)atof(strchr(floodKey,':')+1);
    if(strstr(netRx,"\"comet_available\":false"))cometAvailable=0;
    char *opened=strstr(netRx,"\"opened_chests\":[");if(opened){opened=strchr(opened,'[')+1;while(*opened&&*opened!=']'){while(*opened==' '||*opened==',')opened++;int c=atoi(opened);if(c>=0&&c<CHEST_COUNT){chests[c].open=1;chests[c].timer=20;}while(*opened&&*opened!=','&&*opened!=']')opened++;}}
    char *plist=strstr(netRx,"\"players\":[");if(plist){char *pend=strstr(plist,"\"flood_remaining\"");char *cur=strchr(plist,'{');while(cur&&pend&&cur<pend){char idbuf[48]="";char *ip=strstr(cur,"\"id\":\"");char *pp=strstr(cur,"\"position\":[");if(!ip||ip>pend||!pp||pp>pend)break;ip+=6;sscanf(ip,"%47[^\"]",idbuf);Vector3 v={0};float ry=0;if(sscanf(strchr(pp,'[')+1,"%f , %f , %f",&v.x,&v.y,&v.z)==3){jsonNum(cur,"rotation_y",&ry);remoteUpdate(idbuf,v,ry,1);}cur=strchr(cur+1,'}');if(cur)cur=strchr(cur+1,'{');}}
    if(!netSetNonblocking(fd)){netClose(fd);netfd=netInvalidSocket();return 0;}netConnected=1;return 1;
}
static void netSend(const char *json){if(netConnected){size_t n=strlen(json),sent=0;while(sent<n){int64_t k=netSendBytes(netfd,json+sent,n-sent);if(k<=0){netConnected=0;strcpy(status,"Disconnected from host");break;}sent+=(size_t)k;}}}
static void sendPosition(Vector3 p){char b[256];snprintf(b,sizeof b,"{\"type\":\"position\",\"position\":[%.3f,%.3f,%.3f],\"rotation_y\":%.5f}\n",p.x,p.y-2.0f,p.z,yaw);netSend(b);}
static void sendChatText(const char *text){char b[512];size_t at=0;at+=(size_t)snprintf(b+at,sizeof(b)-at,"{\"type\":\"chat\",\"text\":\"");for(const char *p=text;*p&&at<sizeof(b)-4;p++){if(*p=='"'||*p=='\\')b[at++]='\\';if(*p=='\n'||*p=='\r')continue;b[at++]=*p;}b[at++]='"';b[at++]='}';b[at++]='\n';b[at]=0;netSend(b);}
static int jsonNum(const char *s,const char *key,float *v){char k[80];snprintf(k,sizeof k,"\"%s\":",key);char *p=strstr((char*)s,k);if(!p)return 0;*v=(float)atof(strchr(p,':')+1);return 1;}
static void jsonString(const char *s,const char *key,char *out,size_t cap){char k[80];snprintf(k,sizeof k,"\"%s\":\"",key);const char *p=strstr(s,k);if(!p||cap==0){if(cap)out[0]=0;return;}p+=strlen(k);size_t n=0;while(*p&&*p!='\"'&&n+1<cap){if(*p=='\\'&&p[1]){p++;out[n++]=(*p=='n'||*p=='t')?' ':*p;p++;}else out[n++]=*p++;}out[n]=0;}
static void remoteUpdate(const char *id,Vector3 p,float ry,int create){for(int i=0;i<remoteCount;i++)if(!strcmp(remotes[i].id,id)){remotes[i].target=p;remotes[i].yaw=ry;remotes[i].active=1;return;}if(create&&remoteCount<32){Remote *r=&remotes[remoteCount++];snprintf(r->id,sizeof r->id,"%s",id);r->p=r->target=p;r->yaw=ry;r->active=1;}}
static void handleNetLine(char *line){
    char type[40]="";char *t=strstr(line,"\"type\":\"");if(!t)return;t+=8;sscanf(t,"%39[^\"]",type);
    if(!strcmp(type,"player_join")||!strcmp(type,"player_update")){char id[48]="";char *p=strstr(line,"\"id\":\"");if(p){p+=6;sscanf(p,"%47[^\"]",id);}p=strstr(line,"\"position\":[");if(p){Vector3 v;float ry=0;if(sscanf(strchr(p,'[')+1,"%f , %f , %f",&v.x,&v.y,&v.z)==3){jsonNum(line,"rotation_y",&ry);remoteUpdate(id,v,ry,1);}}}
    else if(!strcmp(type,"player_leave")){char id[48]="";char *p=strstr(line,"\"id\":\"");if(p){p+=6;sscanf(p,"%47[^\"]",id);}for(int i=0;i<remoteCount;i++)if(!strcmp(remotes[i].id,id)){remotes[i]=remotes[--remoteCount];break;}}
    else if(!strcmp(type,"attack")){char *a=strstr(line,"\"attack\":\"");int k=-1;if(a){a+=10;for(int j=0;j<7;j++)if(!strncmp(a,names[j],strlen(names[j]))){k=j;break;}}char *o=strstr(line,"\"origin\":["),*d=strstr(line,"\"direction\":[");Vector3 op,dir;if(k>=0&&o&&d&&sscanf(strchr(o,'[')+1,"%f , %f , %f",&op.x,&op.y,&op.z)==3&&sscanf(strchr(d,'[')+1,"%f , %f , %f",&dir.x,&dir.y,&dir.z)==3){for(int i=0;i<MAX_SHOTS;i++)if(!shots[i].active){char owner[48]="";char *q=strstr(line,"\"id\":\"");if(q){q+=6;sscanf(q,"%47[^\"]",owner);}shots[i]=(Shot){.p=op,.v=Vector3Scale(Vector3Normalize(dir),(float)speeds[k]),.type=k,.active=1};snprintf(shots[i].owner,sizeof shots[i].owner,"%s",owner);break;}}}
    else if(!strcmp(type,"flood_start")){jsonNum(line,"remaining",&flood);}
    else if(!strcmp(type,"chest_opened")){float ci;if(jsonNum(line,"chest_id",&ci)&&ci>=0&&ci<CHEST_COUNT){chests[(int)ci].open=1;chests[(int)ci].timer=20;}}
    else if(!strcmp(type,"player_hit")){char target[48]="";char *p=strstr(line,"\"target_id\":\"");if(p){p+=13;sscanf(p,"%47[^\"]",target);}if(!strcmp(target,playerId)){char *a=strstr(line,"\"attack\":\"");if(a){a+=10;if(!strncmp(a,"moai",4)){health=fmaxf(0,health-25);flash=.25f;}if(!strncmp(a,"fire",4)){burn=2;burnTick=0;}if(!strncmp(a,"ice",3))freeze=1;if(!strncmp(a,"bomb",4)||!strncmp(a,"knockback",9)){char *d=strstr(line,"\"direction\":[");Vector3 dir={0,1,0};if(d)sscanf(strchr(d,'[')+1,"%f , %f , %f",&dir.x,&dir.y,&dir.z);knockbackVelocity=Vector3Add(knockbackVelocity,Vector3Scale((Vector3){dir.x,0,dir.z},30));knockbackVelocity.y=fmaxf(knockbackVelocity.y,10);}}}}
    else if(!strcmp(type,"chat")){char name[48]="Player",msg[181]="";jsonString(line,"name",name,sizeof name);jsonString(line,"text",msg,sizeof msg);if(chatLineCount==6){for(int i=1;i<6;i++)memcpy(chatLines[i-1],chatLines[i],sizeof chatLines[i]);chatLineCount=5;}snprintf(chatLines[chatLineCount++],sizeof chatLines[0],"%.47s: %.180s",name,msg);}
    else if(!strcmp(type,"comet_strike")){health=0;alive=0;matchOver=1;strcpy(status,"COMET STRIKE — match ended");}
    else if(!strcmp(type,"comet_unavailable")){cometAvailable=0;tell("The comet has already been used this match");}
    else if(!strcmp(type,"match_end")){matchOver=1;alive=0;strcpy(status,"Match ended");}
    else if(!strcmp(type,"disconnected")){netConnected=0;strcpy(status,"Disconnected from Python host");}
}
static void pollNetwork(void){if(!netConnected)return;char tmp[16384];int64_t n=netRecvBytes(netfd,tmp,sizeof(tmp));if(n==0){netConnected=0;strcpy(status,"Disconnected from Python host");return;}if(n<0){if(!netWouldBlock()){netConnected=0;strcpy(status,"Disconnected from Python host");}return;}for(int64_t i=0;i<n;i++){if(tmp[i]=='\n'){netRx[netRxLen]=0;handleNetLine(netRx);netRxLen=0;}else if(netRxLen<sizeof(netRx)-2)netRx[netRxLen++]=tmp[i];}}
static Vector3 forwardDir(void){float cp=cosf(pitch);return(Vector3){sinf(yaw)*cp,sinf(pitch),-cosf(yaw)*cp};}
static Vector3 rightDir(void){return(Vector3){cosf(yaw),0,sinf(yaw)};}
static void tell(const char *s){snprintf(banner,sizeof banner,"%s",s);bannerTimer=3.0f;}
static void addShot(int kind){for(int i=0;i<MAX_SHOTS;i++)if(!shots[i].active){Vector3 d=forwardDir();shots[i]=(Shot){.p=Vector3Add(camera.position,Vector3Scale(d,.8f)),.v=Vector3Scale(d,(float)speeds[kind]),.type=kind,.active=1,.age=0};return;}}
static void attack(void){if(!alive||cooldown>0||matchOver)return;if(ammo[selected]<=0){char b[128];snprintf(b,sizeof b,"No %s left! Find a chest.",names[selected]);tell(b);return;}if(selected==6&&!cometAvailable){tell("The comet has already been used this match");return;}ammo[selected]--;addShot(selected);for(int i=0;i<MAX_SHOTS;i++)if(shots[i].active&&!shots[i].owner[0]){snprintf(shots[i].owner,sizeof shots[i].owner,"%s",playerId);break;}Vector3 d=forwardDir(),o=Vector3Add(camera.position,Vector3Scale(d,.8f));char b[384];snprintf(b,sizeof b,"{\"type\":\"attack\",\"attack\":\"%.10s\",\"origin\":[%.4f,%.4f,%.4f],\"direction\":[%.4f,%.4f,%.4f]}\n",names[selected],o.x,o.y,o.z,d.x,d.y,d.z);netSend(b);if(selected==6){cometAvailable=0;matchOver=1;alive=0;strcpy(status,"COMET STRIKE — match ended");}cooldown=.45f;}
static void loot(Chest *c){if(c->open)return;c->open=1;c->timer=20;int drops=2+GetRandomValue(0,1);char out[256]="Loot:";for(int d=0;d<drops;d++){int r=GetRandomValue(0,99),sum=0,k=0;for(;k<6;k++){sum+=weights[k];if(r<sum)break;}if(k>6)k=6;int q=GetRandomValue(qmin[k],qmax[k]);ammo[k]+=q;char part[48];snprintf(part,sizeof part," +%d %s",q,names[k]);strncat(out,part,sizeof(out)-strlen(out)-1);}char *at=strstr(out,"Loot:");(void)at;netSend(TextFormat("{\"type\":\"chest_opened\",\"chest_id\":%d}\n",(int)(c-chests)));tell(out);}
static void drawWorld(void){
    for(int i=0;i<blockCount;i++){Block b=blocks[i];DrawModel(blockModels[b.tex],b.p,1,WHITE);DrawCubeWires(b.p,1,1,1,(Color){0,0,0,32});}
    DrawModelEx(blockModels[2],(Vector3){0,-.05f,0},(Vector3){0,1,0},0,(Vector3){50,.1f,50},(Color){112,195,112,255});
    for(int i=0;i<CHEST_COUNT;i++)if(!chests[i].open){Vector3 p=chests[i].p;if(chestModel.meshCount>0){DrawModelEx(chestModel,(Vector3){p.x,p.y-.5f,p.z},(Vector3){0,1,0},0,(Vector3){3.5f,3.5f,3.5f},WHITE);}else DrawCube((Vector3){p.x,p.y+.5f,p.z},1.2f,1,1.2f,(Color){181,117,43,255});}
    if(flood>0)DrawCube((Vector3){0,1,0},60,.1f,60,(Color){36,130,255,140});
    for(int i=0;i<MAX_SHOTS;i++)if(shots[i].active){Texture2D t=icons[shots[i].type];Vector3 p=shots[i].p;DrawBillboard(camera,t,p,1.5f,WHITE);}
}
static void drawHUD(void){int w=GetScreenWidth(),h=GetScreenHeight();DrawRectangle(0,0,w,5,(Color){30,34,41,220});DrawRectangle(0,0,(int)(w*health/100.0f),5,health>30?(Color){59,213,122,255}:RED);
    DrawText(TextFormat("HEALTH  %d%%",health),24,24,20,WHITE);DrawText(status,24,h-42,16,(Color){222,228,237,255});for(int i=0;i<chatLineCount;i++)DrawText(chatLines[i],24,h-150-(chatLineCount-1-i)*22,18,WHITE);if(chatOpen){DrawRectangle(16,h-112,w-32,40,(Color){12,16,25,230});DrawText(TextFormat("> %s_",chatInput),28,h-105,22,WHITE);}
    if(bannerTimer>0){int tw=MeasureText(banner,22);DrawRectangle(w/2-tw/2-18,58,tw+36,42,(Color){14,20,31,220});DrawText(banner,w/2-tw/2,68,22,GOLD);}
    for(int i=0;i<7;i++){int x=w/2-224+i*64,y=h-112;Color border=i==selected?GOLD:(Color){60,66,79,255};DrawRectangle(x-3,y-3,54,54,border);DrawRectangle(x,y,48,48,(Color){23,28,39,235});if(icons[i].id)DrawTexturePro(icons[i],(Rectangle){0,0,(float)icons[i].width,(float)icons[i].height},(Rectangle){x+5,y+5,38,38},(Vector2){0,0},0,ammo[i]>0?WHITE:(Color){120,120,120,130});DrawText(TextFormat("%d",i+1),x+2,y-19,14,LIGHTGRAY);DrawText(TextFormat("%d",ammo[i]),x+31,y+33,14,ammo[i]>0?WHITE:RED);}
    DrawCircle(w/2,h/2,2,WHITE);DrawCircleLines(w/2,h/2,7,(Color){255,255,255,170});
    if(flash>0)DrawRectangle(0,0,w,h,(Color){255,45,35,(unsigned char)(flash*100)});
}
static int playerBlocked(float x,float feetY,float z){
    const float radius=.32f,height=1.8f;
    for(int i=0;i<blockCount;i++){Block b=blocks[i];if(x+radius>b.p.x-.5f&&x-radius<b.p.x+.5f&&z+radius>b.p.z-.5f&&z-radius<b.p.z+.5f&&feetY<b.p.y+.5f-.01f&&feetY+height>b.p.y-.5f+.01f)return 1;}
    return 0;
}
static float landingHeight(float x,float z,float oldY,float nextY){
    float top=(fabsf(x)<=24.68f&&fabsf(z)<=24.68f)?0.0f:-1000.0f;
    if(nextY<=top&&oldY>=top-.08f&&top> -1000)return top;
    for(int i=0;i<blockCount;i++){Block b=blocks[i];float h=b.p.y+.5f;if(x+.32f>b.p.x-.5f&&x-.32f<b.p.x+.5f&&z+.32f>b.p.z-.5f&&z-.32f<b.p.z+.5f&&nextY<=h&&oldY>=h-.08f&&h>top)top=h;}
    return top;
}
int main(int argc,char **argv){
    int offline=0;const char *host="127.0.0.1",*port="27016";
    int socketStarted=0;
    for(int i=1;i<argc;i++){if(!strcmp(argv[i],"--offline"))offline=1;else if(!strcmp(argv[i],"--host")&&i+1<argc)host=argv[++i];else if(!strcmp(argv[i],"--port")&&i+1<argc)port=argv[++i];}
    SetConfigFlags(FLAG_MSAA_4X_HINT|FLAG_WINDOW_RESIZABLE);InitWindow(1280,720,"Emoji Ga-me — raylib C");SetTargetFPS(120);DisableCursor();
    if(!offline){if(!netStartup()){fprintf(stderr,"Could not initialize the network socket library.\n");CloseWindow();return 1;}socketStarted=1;snprintf(status,sizeof status,"Connecting to %s:%s ...",host,port);if(!connectHost(host,port)){fprintf(stderr,"Could not join Python game host at %s:%s\nUse --offline for local play.\n",host,port);netCleanup();CloseWindow();return 1;}snprintf(status,sizeof status,"Connected: %.8s  |  WASD move  |  Space jump  |  Click throw  |  E chest  |  T chat",playerId);}
    for(int i=0;i<3;i++){const char *n=i==0?"gray_cube":i==1?"green_cube":"white_cube";blockTex[i]=LoadTexture(TextFormat("assets/%s.png",n));blockModels[i]=LoadModelFromMesh(GenMeshCube(1,1,1));if(blockModels[i].materialCount>0)blockModels[i].materials[0].maps[MATERIAL_MAP_DIFFUSE].texture=blockTex[i];}
    skyTex=LoadTexture("assets/sky_default.jpg");for(int i=0;i<7;i++)icons[i]=LoadTexture(TextFormat("assets/emojis/%s.png",names[i]));
    playerModel=LoadModel("assets/marsey/model.obj");playerTex=LoadTexture("assets/marsey/Material_baseColor.png");if(playerModel.materialCount>0)playerModel.materials[0].maps[MATERIAL_MAP_DIFFUSE].texture=playerTex;
    chestModel=LoadModel("assets/box/box.obj");chestTex=LoadTexture("assets/box/box.png");if(chestModel.materialCount>0)chestModel.materials[0].maps[MATERIAL_MAP_DIFFUSE].texture=chestTex;
    if(blockCount==0){loadWorld();}
    for(int i=0;i<CHEST_COUNT;i++){chests[i].p=chestPositions[i];if(!chests[i].open)chests[i].timer=0;}
    camera=(Camera3D){0};camera.position=(Vector3){0,2,0};camera.target=(Vector3){0,2,-1};camera.up=(Vector3){0,1,0};camera.fovy=75;camera.projection=CAMERA_PERSPECTIVE;
    float playerFeetY=0;int grounded=1;
    while(!WindowShouldClose()){
        float dt=GetFrameTime();if(dt>.05f)dt=.05f;pollNetwork();cooldown=fmaxf(0,cooldown-dt);bannerTimer=fmaxf(0,bannerTimer-dt);flash=fmaxf(0,flash-dt);
        if(IsKeyPressed(KEY_T)&&netConnected){chatOpen=!chatOpen;chatInput[0]=0;}if(chatOpen){int ch;while((ch=GetCharPressed())>0){size_t n=strlen(chatInput),need=(ch<0x80)?1:(ch<0x800)?2:(ch<0x10000)?3:4;if(ch>=32&&ch<=0x10ffff&&n+need<sizeof chatInput){if(need==1)chatInput[n++]=(char)ch;else if(need==2){chatInput[n++]=(char)(0xc0|(ch>>6));chatInput[n++]=(char)(0x80|(ch&0x3f));}else if(need==3){chatInput[n++]=(char)(0xe0|(ch>>12));chatInput[n++]=(char)(0x80|((ch>>6)&0x3f));chatInput[n++]=(char)(0x80|(ch&0x3f));}else{chatInput[n++]=(char)(0xf0|(ch>>18));chatInput[n++]=(char)(0x80|((ch>>12)&0x3f));chatInput[n++]=(char)(0x80|((ch>>6)&0x3f));chatInput[n++]=(char)(0x80|(ch&0x3f));}chatInput[n]=0;}}if(IsKeyPressed(KEY_BACKSPACE)){size_t n=strlen(chatInput);if(n){do{n--;}while(n>0&&((unsigned char)chatInput[n]&0xc0)==0x80);chatInput[n]=0;}}if(IsKeyPressed(KEY_ENTER)){if(chatInput[0])sendChatText(chatInput);chatOpen=0;chatInput[0]=0;}if(IsKeyPressed(KEY_ESCAPE)){chatOpen=0;chatInput[0]=0;}}else{Vector2 md=GetMouseDelta();yaw+=md.x*.0025f;pitch-=md.y*.0025f;if(pitch>1.45f)pitch=1.45f;if(pitch< -1.45f)pitch=-1.45f;}
        if(IsKeyPressed(KEY_ONE))selected=0;
        if(IsKeyPressed(KEY_TWO))selected=1;
        if(IsKeyPressed(KEY_THREE))selected=2;
        if(IsKeyPressed(KEY_FOUR))selected=3;
        if(IsKeyPressed(KEY_FIVE))selected=4;
        if(IsKeyPressed(KEY_SIX))selected=5;
        if(IsKeyPressed(KEY_SEVEN))selected=6;
        float wheel=GetMouseWheelMove();if(wheel!=0)selected=(selected+(wheel>0?6:1))%7;
        if(IsKeyPressed(KEY_TAB)){EnableCursor();strcpy(status,"Paused — click game window to resume");while(!WindowShouldClose()&&!IsMouseButtonPressed(MOUSE_BUTTON_LEFT)){BeginDrawing();ClearBackground((Color){19,25,38,255});DrawText("PAUSED",GetScreenWidth()/2-70,GetScreenHeight()/2-20,40,WHITE);DrawText("Click to resume",GetScreenWidth()/2-80,GetScreenHeight()/2+30,20,LIGHTGRAY);EndDrawing();}DisableCursor();strcpy(status,"WASD move  |  Space jump  |  Mouse look / throw  |  E chest  |  T chat");}
        Vector3 playerBase={camera.position.x,playerFeetY,camera.position.z};
        if(!chatOpen&&IsKeyPressed(KEY_E)){float best=3.5f;int found=-1;for(int i=0;i<CHEST_COUNT;i++)if(!chests[i].open){float d=Vector3Distance(playerBase,chests[i].p);if(d<best){best=d;found=i;}}if(found>=0)loot(&chests[found]);}
        if(!chatOpen&&IsMouseButtonPressed(MOUSE_BUTTON_LEFT))attack();
        Vector3 move={0};Vector3 f=forwardDir();f.y=0;f=Vector3Normalize(f);Vector3 r=rightDir();if(!chatOpen&&(IsKeyDown(KEY_W)||IsKeyDown(KEY_Z)))move=Vector3Add(move,f);if(!chatOpen&&IsKeyDown(KEY_S))move=Vector3Subtract(move,f);if(!chatOpen&&IsKeyDown(KEY_D))move=Vector3Add(move,r);if(!chatOpen&&(IsKeyDown(KEY_A)||IsKeyDown(KEY_Q)))move=Vector3Subtract(move,r);
        if(Vector3Length(move)>0&&freeze<=0){Vector3 step=Vector3Scale(Vector3Normalize(move),7*dt);float nx=camera.position.x+step.x,nz=camera.position.z+step.z;if(!playerBlocked(nx,playerFeetY,camera.position.z))camera.position.x=nx;if(!playerBlocked(camera.position.x,playerFeetY,nz))camera.position.z=nz;}
        if(freeze<=0&&Vector3Length(knockbackVelocity)>.1f){float kx=camera.position.x+knockbackVelocity.x*dt,kz=camera.position.z+knockbackVelocity.z*dt;if(!playerBlocked(kx,playerFeetY,camera.position.z))camera.position.x=kx;if(!playerBlocked(camera.position.x,playerFeetY,kz))camera.position.z=kz;verticalVelocity+=knockbackVelocity.y*dt;knockbackVelocity=Vector3Scale(knockbackVelocity,fmaxf(0,1-2.5f*dt));knockbackVelocity.y-=9.8f*dt;}
        if(IsKeyPressed(KEY_SPACE)&&grounded&&freeze<=0){verticalVelocity=7.5f;grounded=0;}
        if(freeze<=0)verticalVelocity-=20*dt;
        float oldFeetY=playerFeetY,nextFeetY=playerFeetY+verticalVelocity*dt;
        float support=landingHeight(camera.position.x,camera.position.z,oldFeetY,nextFeetY);
        if(verticalVelocity<=0&&nextFeetY<=support&&oldFeetY>=support-.08f){nextFeetY=support;verticalVelocity=0;grounded=1;}else{grounded=0;if(playerBlocked(camera.position.x,nextFeetY,camera.position.z)){nextFeetY=oldFeetY;if(verticalVelocity>0)verticalVelocity=0;}}
        playerFeetY=nextFeetY;camera.position.y=playerFeetY+2.0f;camera.target=Vector3Add(camera.position,forwardDir());
        playerBase=(Vector3){camera.position.x,playerFeetY,camera.position.z};
        for(int i=0;i<CHEST_COUNT;i++){if(chests[i].open){chests[i].timer-=dt;if(chests[i].timer<=0)chests[i].open=0;}else if(Vector3Distance(playerBase,chests[i].p)<1.6f)loot(&chests[i]);}
        if(freeze>0)freeze=fmaxf(0,freeze-dt);
        if(burn>0){burn-=dt;burnTick+=dt;if(burnTick>=1){burnTick-=1;health=fmaxf(0,health-5);flash=.25f;}}else burnTick=0;
        if(flood>0){flood-=dt;if(playerFeetY<=1){waterTick+=dt;if(waterTick>=1){waterTick-=1;health=fmaxf(0,health-2);}}}else waterTick=0;
        for(int i=0;i<MAX_SHOTS;i++)if(shots[i].active){Shot *s=&shots[i];s->v.y-=gravities[s->type]*dt;Vector3 old=s->p;s->p=Vector3Add(s->p,Vector3Scale(s->v,dt));s->age+=dt;int impact=(s->p.y<-.45f||s->age>4);int hit=-1;for(int rmi=0;rmi<remoteCount;rmi++){if(!strcmp(s->owner,playerId))continue;if(Vector3Distance((Vector3){remotes[rmi].p.x,remotes[rmi].p.y+0.9f,remotes[rmi].p.z},s->p)<0.9f){hit=rmi;impact=1;break;}}if(impact){if(s->type==5){for(int rmi=0;rmi<remoteCount;rmi++)if(!strcmp(s->owner,playerId)){Vector3 d=Vector3Subtract(remotes[rmi].p,s->p);if(Vector3Length(d)<=7){Vector3 nd=Vector3Normalize(d);char msg[256];snprintf(msg,sizeof msg,"{\"type\":\"player_hit\",\"target_id\":\"%.47s\",\"attack\":\"bomb\",\"direction\":[%.3f,%.3f,%.3f]}\n",remotes[rmi].id,nd.x,nd.y,nd.z);netSend(msg);}}}else if(hit>=0&&netConnected&&(!strcmp(names[s->type],"moai")||!strcmp(names[s->type],"knockback")||!strcmp(names[s->type],"fire")||!strcmp(names[s->type],"ice"))){Vector3 nd=Vector3Normalize(s->v);char msg[256];snprintf(msg,sizeof msg,"{\"type\":\"player_hit\",\"target_id\":\"%.47s\",\"attack\":\"%.10s\",\"direction\":[%.3f,%.3f,%.3f]}\n",remotes[hit].id,names[s->type],nd.x,nd.y,nd.z);netSend(msg);}else if(!netConnected){if(s->type==5&&Vector3Distance(camera.position,s->p)<7)health=fmaxf(0,health-25);if(s->type==2&&Vector3Distance(camera.position,s->p)<1.2f)health=fmaxf(0,health-25);if(s->type==1&&Vector3Distance(camera.position,s->p)<1.2f)burn=2;if(s->type==0&&Vector3Distance(camera.position,s->p)<1.2f)freeze=1;}if(s->type==6&&netConnected)netSend("{\"type\":\"comet_strike\"}\n");(void)old;s->active=0;}}
        if(netConnected){netPositionTimer+=dt;if(netPositionTimer>=.1f){netPositionTimer=0;sendPosition(camera.position);}}
        for(int i=0;i<remoteCount;i++){Vector3 delta=Vector3Subtract(remotes[i].target,remotes[i].p);remotes[i].p=Vector3Add(remotes[i].p,Vector3Scale(delta,fminf(1,dt*12)));}
        if(playerFeetY< -10){health=0;alive=0;}if(health<=0){health=0;alive=0;if(!matchOver)strcpy(status,"KNOCKED OUT — close the window to exit");if(netConnected&&!deathSent){netSend("{\"type\":\"death\"}\n");deathSent=1;}}
        BeginDrawing();ClearBackground((Color){118,174,225,255});
        BeginMode3D(camera);drawWorld();for(int ri=0;ri<remoteCount;ri++)if(playerModel.meshCount>0){Vector3 avatarPos=remotes[ri].p;avatarPos.y+=PLAYER_MODEL_FLOOR_OFFSET;DrawModelEx(playerModel,avatarPos,(Vector3){0,1,0},remotes[ri].yaw*180/PI_F,(Vector3){.75f,.75f,.75f},WHITE);}EndMode3D();drawHUD();if(!alive){DrawRectangle(0,0,GetScreenWidth(),GetScreenHeight(),(Color){5,8,15,150});DrawText("MATCH OVER",GetScreenWidth()/2-145,GetScreenHeight()/2-28,48,WHITE);}EndDrawing();
    }
    if(netConnected){netShutdown(netfd);netClose(netfd);}if(socketStarted)netCleanup();for(int i=0;i<3;i++){UnloadModel(blockModels[i]);UnloadTexture(blockTex[i]);}for(int i=0;i<7;i++)UnloadTexture(icons[i]);if(skyTex.id)UnloadTexture(skyTex);if(playerTex.id)UnloadTexture(playerTex);if(chestTex.id)UnloadTexture(chestTex);if(playerModel.meshCount)UnloadModel(playerModel);if(chestModel.meshCount)UnloadModel(chestModel);CloseWindow();return 0;
}
