import sys, json
from pathlib import Path
sys.path.insert(0, str(Path(__file__).parent / 'runtime'))
import pydicom
import numpy as np
from PIL import Image, ImageDraw

import argparse
parser = argparse.ArgumentParser()
parser.add_argument('root', type=Path, help='本次影像分析的工作目录')
parser.add_argument('--series', help='可选，导出指定 CT 序列的切片及体数据')
args = parser.parse_args()
ROOT = args.root
OUT = ROOT / 'ct_analysis'
OUT.mkdir(exist_ok=True)
series = {}
for f in ROOT.rglob('*.dcm'):
    if 'runtime' in f.parts or 'ct_analysis' in f.parts: continue
    ds = pydicom.dcmread(f)
    key = str(ds.SeriesNumber)
    series.setdefault(key, []).append((f, ds))

summary = []
for key, items in sorted(series.items(), key=lambda x:int(x[0])):
    items.sort(key=lambda item:int(getattr(item[1], 'InstanceNumber', 0)))
    ds = items[0][1]
    entry = {'series':key, 'description':str(getattr(ds,'SeriesDescription','')), 'count':len(items),
        'modality':str(ds.Modality), 'date':str(ds.StudyDate),
        'rows':int(ds.Rows), 'cols':int(ds.Columns),
        'thickness':str(getattr(ds,'SliceThickness','')), 'spacing':str(getattr(ds,'PixelSpacing','')),
        'orientation':str(getattr(ds,'ImageOrientationPatient','')),
        'first_position':str(getattr(ds,'ImagePositionPatient','')), 'last_position':str(getattr(items[-1][1],'ImagePositionPatient','')),
        'transfer':str(ds.file_meta.TransferSyntaxUID), 'sop_class':str(ds.SOPClassUID),
        'image_type':str(getattr(ds,'ImageType','')), 'window_center':str(getattr(ds,'WindowCenter','')), 'window_width':str(getattr(ds,'WindowWidth',''))}
    summary.append(entry)
print(json.dumps(summary, indent=2, ensure_ascii=False))
(OUT/'series_summary.json').write_text(json.dumps(summary, indent=2, ensure_ascii=False), encoding='utf-8')

def pixels(ds):
    arr = ds.pixel_array
    if arr.ndim == 3 and arr.shape[-1] in [3,4]:
        return arr.astype(np.uint8)
    arr = arr.astype(np.float32)*float(getattr(ds,'RescaleSlope',1))+float(getattr(ds,'RescaleIntercept',0))
    return arr

def view(ds, width=1800, center=450):
    arr = pixels(ds)
    if arr.ndim==3:
        return Image.fromarray(arr[:,:,:3])
    a = np.clip((arr-(center-width/2))/width*255,0,255).astype(np.uint8)
    if str(getattr(ds,'PhotometricInterpretation',''))=='MONOCHROME1': a=255-a
    return Image.fromarray(a).convert('RGB')

def sheet(key, indices, name, size=256, cols=5, width=1800, center=450):
    items=series[str(key)]
    rows=(len(indices)+cols-1)//cols
    canvas=Image.new('RGB',(cols*size,rows*(size+24)),(20,20,20))
    d=ImageDraw.Draw(canvas)
    for j,idx in enumerate(indices):
        f,ds=items[idx]
        img=view(ds,width,center)
        img.thumbnail((size,size))
        x=(j%cols)*size; y=(j//cols)*(size+24)
        canvas.paste(img,(x+(size-img.width)//2,y+(size-img.height)//2))
        d.text((x+6,y+size+3),f'S{key} / #{ds.InstanceNumber}',fill='white')
    canvas.save(OUT/name)

for key in series:
    n=len(series[key])
    if n<=30:
        sheet(key,list(range(n)),f'series_{key}_all.png',size=320,cols=5)
    else:
        sheet(key,list(range(0,n,10)),f'series_{key}_overview.png',size=300,cols=5)

if args.series:
    if args.series not in series:
        parser.error('未找到指定序列')
    bone = series[args.series]
    for num, (_, ds) in enumerate(bone, 1):
        view(ds, 2000, 200).save(OUT / f's{args.series}_{num}.png')
    volume = np.stack([pixels(ds) for _, ds in bone])
    np.save(OUT / 'bone_hu.npy', volume)
    for start in range(0, len(bone), 25):
        sheet(args.series, list(range(start, min(start + 25, len(bone)))),
              f'axial_detail_{start + 1}.png', width=2000, center=200)
    for axis, stack in [('sagittal', volume.transpose(2, 0, 1)),
                        ('coronal', volume.transpose(1, 0, 2))]:
        positions = np.linspace(0, len(stack) - 1, min(30, len(stack)), dtype=int)
        canvas = Image.new('RGB', (1500, ((len(positions) + 4) // 5) * 324), (15, 15, 15))
        draw = ImageDraw.Draw(canvas)
        for j, p in enumerate(positions):
            a = np.clip((stack[p] + 800) / 2000 * 255, 0, 255).astype(np.uint8)
            im = Image.fromarray(a).convert('RGB')
            ds = bone[0][1]
            spacing = float(ds.PixelSpacing[0 if axis == 'sagittal' else 1])
            depth = abs(float(getattr(ds, 'SpacingBetweenSlices', None) or ds.SliceThickness))
            im = im.resize((max(1, round(im.width * spacing / depth)), im.height))
            im.thumbnail((300, 300))
            x, y = (j % 5) * 300, (j // 5) * 324
            canvas.paste(im, (x + (300 - im.width) // 2, y))
            draw.text((x + 6, y + 303), f'{axis} voxel {p}', fill='white')
        canvas.save(OUT / f'mpr_{axis}.png')
