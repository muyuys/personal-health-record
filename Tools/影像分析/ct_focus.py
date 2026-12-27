import sys
from pathlib import Path
import argparse
parser = argparse.ArgumentParser()
parser.add_argument('root', type=Path, help='本次影像分析的工作目录')
parser.add_argument('date')
parser.add_argument('series', type=int)
parser.add_argument('starts', type=int, nargs='+')
args = parser.parse_args()
BASE = args.root
SRC=BASE/'检查'
sys.path.insert(0,str(Path(__file__).parent/'runtime'))
import pydicom
import numpy as np
from PIL import Image,ImageDraw
OUT=BASE/'longitudinal_analysis'
OUT.mkdir(exist_ok=True)
date, num, starts = args.date, args.series, args.starts
folder=next(p for p in SRC.iterdir() if p.is_dir() and p.name.endswith(date))
sdir=next(p for p in folder.iterdir() if p.is_dir() and p.name.startswith(f'[{num}]'))
pairs=[]
for f in sdir.glob('*.dcm'):
    ds=pydicom.dcmread(f,stop_before_pixels=True);pairs.append((int(ds.InstanceNumber),f))
pairs.sort();lookup=dict(pairs)
for start in starts:
    cv=Image.new('RGB',(1500,1620),(12,12,12));draw=ImageDraw.Draw(cv)
    for j,i in enumerate(range(start,start+25)):
        ds=pydicom.dcmread(lookup[i]);a=ds.pixel_array.astype(np.float32)*float(getattr(ds,'RescaleSlope',1))+float(getattr(ds,'RescaleIntercept',0))
        im=Image.fromarray(np.clip((a+800)/2000*255,0,255).astype(np.uint8)).convert('RGB')
        im.thumbnail((300,300))
        x=j%5*300;y=j//5*324;cv.paste(im,(x+(300-im.width)//2,y))
        draw.text((x+5,y+303),f'{date} S{num} #{i}',fill='white')
        im.save(OUT/f'{date}_ct_{i}.png')
    cv.save(OUT/f'{date}_ct_focus_{start}.png')
