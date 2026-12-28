import numpy as np
import gcoordinator as gc

# Layers are 0.7 mm apart (layer_height=0.7): use a nozzle wide enough for them.

LAYER=150
base_rad = 50

paths=[]
for height in range(LAYER):
    arg = np.linspace(0, np.pi*2,203)
    amp = 2
    rad = base_rad+amp*np.sin(arg*50.5+np.pi*height) + 5*np.sin((height+arg/(2*np.pi))/LAYER*np.pi*5)
    x = rad*np.cos(arg )
    y = rad*np.sin(arg )
    z = np.maximum(np.linspace(height*0.7, (height+1)*0.7, 203), 0.7)   # the first round is flat
    wave_wall = gc.Path(x, y, z, layer_height=0.7)
    paths.append(wave_wall)

    if height <2:
        arg = np.linspace(0, np.pi*2,401)
        rad = base_rad-2  
        x = rad*np.cos(arg )
        y = rad*np.sin(arg )
        z = np.full_like(arg, height*0.7+0.7)
        inner_wall = gc.Path(x, y, z, layer_height=0.7)
        paths.append(inner_wall)
        bottom = gc.Infill.line(inner_wall,  spacing=1.2, angle = np.pi/4 + np.pi/2*height, layer_height=0.7)
        paths.append(bottom)
    

gc.preview(paths)
