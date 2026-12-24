import bpy,math,sys,json
from mathutils import Vector
mode=sys.argv[-1]
bpy.ops.wm.read_factory_settings(use_empty=True)
sc=bpy.context.scene
def lin(h):
    c=[int(h[i:i+2],16)/255 for i in(1,3,5)]
    return tuple(x/12.92 if x<=.04045 else((x+.055)/1.055)**2.4 for x in c)
def mat(n,h,rough,bump=0,scale=60,emit=0,coat=0):
    m=bpy.data.materials.new(n); m.use_nodes=True; t=m.node_tree; b=t.nodes['Principled BSDF']
    b.inputs['Base Color'].default_value=(*lin(h),1); b.inputs['Roughness'].default_value=rough
    b.inputs['Coat Weight'].default_value=coat
    if emit: b.inputs['Emission Color'].default_value=(*lin(h),1); b.inputs['Emission Strength'].default_value=emit
    if bump:
        co=t.nodes.new('ShaderNodeTexCoord'); no=t.nodes.new('ShaderNodeTexNoise'); no.inputs['Scale'].default_value=scale
        bu=t.nodes.new('ShaderNodeBump'); bu.inputs['Strength'].default_value=bump; bu.inputs['Distance'].default_value=.02
        t.links.new(co.outputs['Object'],no.inputs['Vector']); t.links.new(no.outputs['Fac'],bu.inputs['Height']); t.links.new(bu.outputs['Normal'],b.inputs['Normal'])
    return m
RED=mat('red','#7d2219',.42,.12,90,coat=.15); DARK=mat('dark','#1a1210',.35,coat=.4); LCD=mat('lcd','#c9d38a',.5,emit=.55)
KEY=mat('key','#f3ead6',.55,.08,120); GRN=mat('grn','#4f7a4a',.5); END=mat('end','#b8402c',.5)
root=bpy.data.objects.new('phone',None); sc.collection.objects.link(root)
def slab(n,x,y,w,h,r,z0,depth,m,bev,top=None):
    """rounded rectangle, optional narrower waist"""
    cu=bpy.data.curves.new(n,'CURVE'); cu.dimensions='2D'; cu.fill_mode='BOTH'
    pts=[]
    for cx,cy,a0 in((w/2-r,h/2-r,0),(-w/2+r,h/2-r,90),(-w/2+r,-h/2+r,180),(w/2-r,-h/2+r,270)):
        for i in range(17):
            a=math.radians(a0+i*90/16); pts.append((cx+r*math.cos(a),cy+r*math.sin(a)))
    s=cu.splines.new('POLY'); s.points.add(len(pts)-1); s.use_cyclic_u=True
    for p,(a,b) in zip(s.points,pts): p.co=(a,b,0,1)
    cu.extrude=max(depth/2-bev,.001); cu.bevel_depth=bev; cu.bevel_resolution=6; cu.offset=-bev
    cu.materials.append(m); o=bpy.data.objects.new(n,cu); sc.collection.objects.link(o)
    o.location=(x,y,z0+depth/2); o.parent=root; return o
W,H=5.6,12.0
slab('body',0,0,W,H,1.15,0,1.3,RED,.42)
slab('face',0,2.72,4.95,5.0,.55,1.17,.17,DARK,.06)
SX,SY,SW,SH=0,2.55,4.4,4.1
slab('lcd',SX,SY,SW,SH,.18,1.27,.09,LCD,.02)
for i in range(7): slab(f'ear{i}',-.6+i*.2,5.42,.09,.24,.044,1.27,.05,mat(f'e{i}','#050303',.8),.01)
keys={}
def key(n,x,y,w,h,m): slab('k'+n,x,y,w,h,min(w,h)*.42,1.2,.34,m,.13); keys[n]=[x,y,w,h]
for n,x,m in(('back',-1.68,KEY),('ok',0,GRN),('end',1.68,END)): key(n,x,-.52,1.42,.66,m)
for i,k in enumerate(['1','2','3','4','5','6','7','8','9','star','0','hash']): key(k,-1.68+(i%3)*1.68,-1.52-(i//4*0+i//3)*1.05,1.42,.78,KEY)
def area(loc,e,size,col,tgt=(0,0,0)):
    l=bpy.data.lights.new('a','AREA'); l.energy=e; l.size=size; l.color=col; o=bpy.data.objects.new('a',l); sc.collection.objects.link(o)
    o.location=loc; o.rotation_euler=(Vector(tgt)-Vector(loc)).to_track_quat('-Z','Y').to_euler()
wd=bpy.data.worlds.new('w'); sc.world=wd; wd.use_nodes=True; wd.node_tree.nodes['Background'].inputs[0].default_value=(1,.93,.85,1)
cam=bpy.data.objects.new('cam',bpy.data.cameras.new('cam')); sc.collection.objects.link(cam); sc.camera=cam
r=sc.render; r.engine='CYCLES'; sc.cycles.device='CPU'; sc.cycles.use_denoising=True; r.threads_mode='FIXED'; r.threads=3
sc.view_settings.view_transform='Standard'
draft='draft' in sys.argv
if mode=='handset':
    wd.node_tree.nodes['Background'].inputs[1].default_value=.28
    area((-7,8,10),1250,5,(1,.94,.87)); area((8,-4,8),180,6,(1,.8,.65))
    cam.location=(0,0,30); cam.data.type='ORTHO'; cam.data.ortho_scale=12.4
    r.resolution_x,r.resolution_y=1200,2480; r.film_transparent=True; r.image_settings.color_mode='RGBA'
    VW,VH=6.0,12.4
    pc=lambda x,y,w,h:[round(v,3) for v in((x-w/2+VW/2)/VW*100,(VH/2-y-h/2)/VH*100,w/VW*100,h/VH*100)]
    json.dump({'screen':pc(SX,SY,SW,SH),'keys':{k:pc(*v) for k,v in keys.items()}},open('layout.json','w'))
    sc.cycles.samples=48
else:
    wd.node_tree.nodes['Background'].inputs[1].default_value=.16
    root.rotation_euler=(0,0,math.radians(-9)); root.location=(6.2,.1,.05)
    def cloth(n,h):
        m=mat(n,h,.92); t=m.node_tree; b=t.nodes['Principled BSDF']; b.inputs['Sheen Weight'].default_value=.25
        co=t.nodes.new('ShaderNodeTexCoord'); hs=[]
        for d in('X','Y'):
            wv=t.nodes.new('ShaderNodeTexWave'); wv.bands_direction=d; wv.inputs['Scale'].default_value=5.5; wv.inputs['Distortion'].default_value=.5; wv.inputs['Detail Scale'].default_value=2
            t.links.new(co.outputs['Object'],wv.inputs['Vector']); hs.append(wv)
        mx=t.nodes.new('ShaderNodeMath'); mx.operation='MAXIMUM'; [t.links.new(w.outputs['Fac'],mx.inputs[i]) for i,w in enumerate(hs)]
        bu=t.nodes.new('ShaderNodeBump'); bu.inputs['Strength'].default_value=.55; bu.inputs['Distance'].default_value=.05
        t.links.new(mx.outputs[0],bu.inputs['Height']); t.links.new(bu.outputs['Normal'],b.inputs['Normal']); return m
    CL=cloth('cloth','#3a2c33'); PK=cloth('pocket','#49363f'); TH=mat('thread','#d9b98a',.8)
    import random; random.seed(4)
    def wr(x,y): return .10*math.sin(x*.55+y*.31)+.07*math.sin(x*.23-y*.9+1)+.035*math.sin(x*1.7+y*1.1)
    ca,sa=math.cos(math.radians(9)),math.sin(math.radians(9))
    def bulge(x,y):
        dx,dy=x-6.2,y-.1; u=dx*ca-dy*sa; v=dx*sa+dy*ca
        d=max(abs(u)-2.6,abs(v)-5.6,0) if True else 0
        d=math.hypot(max(abs(u)-2.6,0),max(abs(v)-5.6,0)); t=max(0,1-d/1.7); return 2.0*t*t*(3-2*t)
    def sheet(n,x0,x1,y0,y1,s,f,m,thick=0):
        nx,ny=int((x1-x0)/s),int((y1-y0)/s); vs=[]
        for j in range(ny+1):
            for i in range(nx+1):
                x,y=x0+(x1-x0)*i/nx,y0+(y1-y0)*j/ny; vs.append((x,y,f(x,y)))
        fs=[(a,a+1,a+nx+2,a+nx+1) for j in range(ny) for i in range(nx) for a in[j*(nx+1)+i]]
        me=bpy.data.meshes.new(n); me.from_pydata(vs,[],fs); me.materials.append(m); [setattr(p,'use_smooth',True) for p in me.polygons]
        o=bpy.data.objects.new(n,me); sc.collection.objects.link(o)
        if thick: q=o.modifiers.new('s','SOLIDIFY'); q.thickness=thick; q.offset=1; b=o.modifiers.new('b','BEVEL'); b.width=.05; b.segments=3
        return o
    base=lambda x,y: wr(x,y)-.25
    pk=lambda x,y: max(base(x,y)+.1,0)+bulge(x,y)*(.9+.1*math.sin(x*2+y))
    sheet('ground',-22,20,-13,19,.12,base,CL)
    TOP=-.95; L,R=1.6,10.8
    sheet('pocket',L,R,-13,TOP,.07,pk,PK,.12); sheet('hem',L,R,TOP-1.0,TOP,.07,lambda x,y:pk(x,y)+.1,PK,.12)
    def stitch(x,y,a,z):
        bpy.ops.mesh.primitive_uv_sphere_add(segments=12,ring_count=8,location=(x,y,z)); o=bpy.context.object; o.scale=(.13,.035,.035); o.rotation_euler=(0,0,a); o.data.materials.append(TH)
    x=L+.25
    while x<R-.2:
        for yy in(TOP-.2,TOP-.82): stitch(x,yy,0,pk(x,yy)+.25)
        x+=.36
    y=TOP-1.15
    while y>-9:
        for xx in(L+.2,L+.48,R-.2,R-.48): stitch(xx,y,math.pi/2,pk(xx,y)+.14)
        y-=.36
    area((14,9,9),2300,4,(1,.76,.52),(5,0,0)); area((-10,8,14),620,9,(.8,.85,1),(0,0,0))
    cam.location=(0,-4.5,27); cam.rotation_euler=(Vector((0,.2,0))-cam.location).to_track_quat('-Z','Y').to_euler(); cam.data.lens=43
    r.resolution_x,r.resolution_y=2400,1350; sc.cycles.samples=40
    if mode=='herom':
        cam.location=(6.2,1.6,27); cam.rotation_euler=(Vector((6.2,4.6,0))-cam.location).to_track_quat('-Z','Y').to_euler(); cam.data.lens=54
        r.resolution_x,r.resolution_y=1080,1900
    import os
    fo=bpy.data.fonts.load(os.getcwd()+'/vt.ttf') if os.path.exists('vt.ttf') else None
    ink=mat('ink','#1d2410',.8)
    def txt(t,x,y,sz):
        c=bpy.data.curves.new('t','FONT'); c.body=t; c.size=sz; c.align_x='LEFT'
        if fo: c.font=fo
        c.materials.append(ink); o=bpy.data.objects.new('t',c); sc.collection.objects.link(o); o.parent=root; o.location=(x,y,1.375)
    txt('Calling',-1.95,3.85,.62); txt('*384*000#',-1.95,2.75,1.02); txt('Hang up',.62,.72,.56)
if draft: r.resolution_percentage=40; sc.cycles.samples=16
r.filepath=f"{__import__('os').getcwd()}/{mode}.png"; bpy.ops.render.render(write_still=True)
