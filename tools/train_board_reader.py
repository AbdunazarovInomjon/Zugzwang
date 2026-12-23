# Trains models/board.onnx, which names the piece on one square of a board picture.
# Needs: pip install torch onnx cairosvg pillow numpy, and a clone of github.com/lichess-org/lila here.
# Run: python tools/train_board_reader.py final 420      ("hold" leaves four piece sets out, to measure accuracy on unseen ones)
import torch,torch.nn as nn,torch.nn.functional as F,cairosvg,io,os,glob,random,sys,time
import numpy as np
from PIL import Image,ImageDraw,ImageFont
torch.set_num_threads(4); torch.manual_seed(1); random.seed(1); np.random.seed(1)
HOLD=sys.argv[1]=='hold'; T=float(sys.argv[2])
root='lila/public/piece/'
skip={'disguised','mono','shapes','letter','kiwen-suwi','xkcd','shahi-ivory-brown','horsey','icpieces','totoy'}
held={'staunty','governor','maestro','merida'}
sets=sorted(s for s in os.listdir(root) if s not in skip and os.path.isdir(root+s))
P=['wP','wN','wB','wR','wQ','wK','bP','bN','bB','bR','bQ','bK']
S=72
def load(s):
    o=[]
    for p in P:
        f=glob.glob(f'{root}{s}/{p}.*')[0]
        im=Image.open(io.BytesIO(cairosvg.svg2png(url=f,output_width=S,output_height=S))) if f.endswith('svg') else Image.open(f)
        a=np.asarray(im.convert('RGBA').resize((S,S),Image.LANCZOS),np.float32)/255
        a=a.copy();a[...,:3]*=a[...,3:];o.append(a.transpose(2,0,1))
    return np.stack(o)
A={}
for s in sets:
    try:A[s]=load(s)
    except Exception as e:print('skip',s,e)
tr=[s for s in A if not(HOLD and s in held)]; te=[s for s in A if s in held]
bank=lambda L:torch.tensor(np.stack([A[s] for s in L]))
# overlays: coordinates, dots, rings, arrows
ov=[np.zeros((4,S,S),np.float32)]
fonts=[ImageFont.truetype(f,z) for f in random.sample(glob.glob('/usr/share/fonts/**/*.ttf',recursive=True),12) for z in(12,15,18)]
for i in range(500):
    im=Image.new('RGBA',(S,S));d=ImageDraw.Draw(im);c=tuple(random.choice([(255,255,255),(0,0,0),tuple(random.randrange(256) for _ in'abc')]))
    k=i%5
    if k<2:d.text(random.choice([(2,1),(S-13,S-20),(S-13,1),(2,S-20)]),random.choice('abcdefgh12345678'),font=random.choice(fonts),fill=c+(255,))
    elif k==2:r=random.randint(8,14);d.ellipse((S/2-r,S/2-r,S/2+r,S/2+r),fill=(0,0,0,random.randint(25,90)))
    elif k==3:d.ellipse((2,2,S-3,S-3),outline=(0,0,0,random.randint(25,90)),width=random.randint(4,8))
    else:
        x=[random.randint(-20,S+20) for _ in range(4)];d.line(x,fill=random.choice([(255,170,0),(20,150,60),(220,40,40)])+(random.randint(90,200),),width=random.randint(8,14))
    a=np.asarray(im,np.float32).copy()/255;a[...,:3]*=a[...,3:];ov.append(a.transpose(2,0,1))
ov=torch.tensor(np.stack(ov))
TH=[((238,238,210),(118,150,86)),((240,217,181),(181,136,99)),((222,227,230),(140,162,173)),((236,236,236),(193,193,192)),((240,240,240),(70,115,160)),((235,209,166),(165,117,80)),((237,214,176),(184,135,98)),((250,240,250),(136,118,182)),((220,220,220),(80,80,85)),((190,190,190),(110,110,110)),((230,215,190),(63,125,120)),((255,255,255),(200,200,200))]
TH=torch.tensor(TH).float()/255
def batch(B,n):
    s=torch.randint(len(B),(n,));y=torch.randint(0,15,(n,));y=torch.where(y>12,torch.zeros_like(y),y) # 0 empty
    pc=B[s,(y-1).clamp(min=0)]*(y>0).view(-1,1,1,1)
    c=TH[torch.randint(len(TH),(n,)),torch.randint(2,(n,))]+torch.randn(n,3)*.05
    r=torch.rand(n)<.12;c[r]=torch.rand(int(r.sum()),3)*.75+.2
    h=torch.rand(n)<.25;hc=torch.tensor([[1.,1.,.2],[.6,.8,.2],[1.,.3,.2],[.3,.6,1.]])[torch.randint(4,(n,))]
    c[h]=c[h]*.5+hc[h]*.5
    bg=c.view(n,3,1,1).expand(n,3,S,S).clone()
    bg+=F.interpolate(torch.randn(n,1,6,S//3),(S,S),mode='bilinear')*.025*(torch.rand(n,1,1,1)<.4)
    # neighbours at the edges after a sloppy crop
    o=ov[torch.randint(len(ov),(n,))*(torch.rand(n)<.4)]
    def comp(b,x):return b*(1-x[:,3:])+x[:,:3]
    z=1/(.82+.25*torch.rand(n));t=torch.zeros(n,2,3);t[:,0,0]=z;t[:,1,1]=z;t[:,:,2]=(torch.rand(n,2)-.5)*.10
    pc=F.grid_sample(pc,F.affine_grid(t,pc.shape,align_corners=False),align_corners=False)
    under=(torch.rand(n,1,1,1)<.6).float()
    x=comp(bg,o*under);x=comp(x,pc);x=comp(x,o*(1-under))
    e=torch.rand(n,2)*.14-.07;q=torch.tensor(TH.reshape(-1,3)[torch.randint(len(TH)*2,(n,))])
    g=(torch.arange(S)+.5)/S*2-1
    zz=1+.0*g; t=torch.zeros(n,2,3);t[:,0,0]=t[:,1,1]=1+(torch.rand(n)-.5)*.1;t[:,:,2]=e
    m=torch.ones(n,1,S,S);G=F.affine_grid(t,x.shape,align_corners=False)
    x=F.grid_sample(x,G,align_corners=False);m=F.grid_sample(m,G,align_corners=False);x=x+(1-m)*q.view(n,3,1,1)
    k=random.choice([18,24,32,40,56,72]);x=F.interpolate(x,(k,k),mode='area')
    x=F.interpolate(x,(32,32),mode='bilinear',antialias=True)
    x=x*(1+torch.randn(n,1,1,1)*.06)+torch.randn(n,1,1,1)*.02+torch.randn_like(x)*.012*random.random()*2
    return x.clamp(0,1),y
def cb(i,o):return[nn.Conv2d(i,o,3,padding=1,bias=False),nn.BatchNorm2d(o),nn.ReLU()]
net=nn.Sequential(*cb(3,24),*cb(24,24),nn.MaxPool2d(2),*cb(24,48),*cb(48,48),nn.MaxPool2d(2),*cb(48,72),*cb(72,72),nn.MaxPool2d(2),nn.Flatten(),nn.Dropout(.2),nn.Linear(72*16,13))
opt=torch.optim.AdamW(net.parameters(),2e-3,weight_decay=1e-3)
B=bank(tr);t0=time.time();i=0
while (el:=time.time()-t0)<T:
    for g in opt.param_groups:g['lr']=2e-3*(1-el/T)+1e-5
    x,y=batch(B,384);l=F.cross_entropy(net(x),y,label_smoothing=.02);opt.zero_grad();l.backward();opt.step();i+=1
    if i%100==0:print(i,round(el),float(l),flush=True)
net.eval()
with torch.no_grad():
    for n,L in[('train',tr)]+[(s,[s]) for s in te]:
        x,y=batch(bank(L),3000);p=net(x).argmax(1);print(n,'acc',float((p==y).float().mean()))
torch.save(net.state_dict(),f'{sys.argv[1]}.pt')
torch.onnx.export(nn.Sequential(net,nn.Softmax(1)),torch.rand(64,3,32,32),f'{sys.argv[1]}.onnx',input_names=['x'],output_names=['p'],opset_version=17,dynamo=False,dynamic_axes={'x':{0:'n'},'p':{0:'n'}})
