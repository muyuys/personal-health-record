from pathlib import Path
from PIL import Image, ImageDraw, ImageFont
import argparse
parser = argparse.ArgumentParser()
parser.add_argument('root', type=Path, help='本次影像分析的工作目录')
parser.add_argument('images', nargs=3, help='ct_analysis 下的三张切片文件名')
args = parser.parse_args()
root = args.root / 'ct_analysis'
canvas=Image.new('RGB',(1320,600),(18,22,28))
d=ImageDraw.Draw(canvas)
font=ImageFont.truetype('C:/Windows/Fonts/msyh.ttc',23)
small=ImageFont.truetype('C:/Windows/Fonts/msyh.ttc',17)
for k, file in enumerate(args.images):
    title, source = f'切片 {k + 1}', Path(file).name
    im=Image.open(root/file)
    im.thumbnail((408,450))
    x=k*440
    canvas.paste(im,(x+(440-im.width)//2,58+(450-im.height)//2))
    d.text((x+20,16),title,font=font,fill=(238,241,245))
    d.text((x+20,518),source,font=small,fill=(179,193,205))
d.text((20,564),'原始 DICOM 的代表切片；用于定位与解释，不能以单张图像确定疼痛来源。',font=small,fill=(179,193,205))
canvas.save(root/'key_images.png')
