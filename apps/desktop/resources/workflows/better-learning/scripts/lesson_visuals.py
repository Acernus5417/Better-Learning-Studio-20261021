"""Compile author figure blocks into durable references and separate course media."""
import hashlib
import json
import os
from pathlib import Path
import re
import tempfile
from xml.etree import ElementTree

from _common import inside, read_json

FOLDER = '附件/可视化'
MAX_BYTES = 8 * 1024 * 1024
IMAGE_SUFFIXES = {'.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.svg'}
FENCE = re.compile(r'^ {0,3}(`{3,}|~{3,})([^\n]*)\n', re.M)


def source_figures(course, knowledge):
    """List actual image files from the source units assigned to the lesson."""
    refs = {(ref.get('source_id'), ref.get('unit_id')) for item in knowledge
            for ref in item.get('source_refs', []) if isinstance(ref, dict)}
    ledger_path = course / '_工作区/转写任务.json'
    if not refs or not ledger_path.is_file():
        return []
    figures = []
    for source in read_json(ledger_path).get('sources', []):
        for unit in source.get('units', []):
            sid, uid = source['id'], unit['id']
            if (sid, uid) not in refs:
                continue
            paths = [path for path in unit.get('assets', []) if Path(path).suffix.lower() in IMAGE_SUFFIXES]
            for number, path in enumerate(dict.fromkeys(paths), 1):
                file = inside(course, path)
                if file.is_file() and file.stat().st_size <= MAX_BYTES:
                    figures.append({'id': f'{sid}/{uid}/{number}', 'path': path,
                                    'source': source.get('name', sid), 'locator': unit.get('locator', uid)})
    return figures


def compile_figures(course, text, figures):
    """Replace visual authoring blocks while preserving their exact position in the lesson."""
    by_id = {figure['id']: figure for figure in figures}
    assets = {}
    output = []
    cursor = 0
    while match := FENCE.search(text, cursor):
        fence, info = match.groups()
        close = re.compile(r'^ {0,3}' + re.escape(fence[0]) + r'{%d,}[ \t]*(?:\n|$)' % len(fence), re.M).search(text, match.end())
        if close is None:
            break
        lang, _, caption = info.strip().partition(' ')
        body = text[match.end():close.start()].strip()
        output.append(text[cursor:match.start()])
        cursor = close.end()
        if lang not in {'course-svg', 'course-demo', 'course-source-figure'}:
            output.append(text[match.start():cursor])
            continue
        alt = caption.strip() or '课程图解'
        data = None
        if lang == 'course-source-figure':
            figure = by_id.get(body)
            if figure:
                alt = caption.strip() or f"{figure['source']} · {figure['locator']}"
                file = inside(course, figure['path'])
                extension = file.suffix.lower()
                try:
                    if file.stat().st_size <= MAX_BYTES:
                        data = file.read_bytes()
                except FileNotFoundError:
                    pass
        else:
            data = body.encode('utf-8')
            extension = '.svg' if lang == 'course-svg' else '.html'
            if len(data) > MAX_BYTES:
                data = None
            elif lang == 'course-svg':
                try:
                    if re.search(r'<!\s*(?:DOCTYPE|ENTITY)\b', body, re.I) or ElementTree.fromstring(body).tag != '{http://www.w3.org/2000/svg}svg':
                        data = None
                except ElementTree.ParseError:
                    data = None
            elif not re.match(r'^(?:<!doctype html>\s*)?<html(?:\s|>)', body, re.I):
                data = None
        if not data:
            output.append(f'> {alt}（图解暂不可用）\n')
            continue
        asset = f'{FOLDER}/{hashlib.sha256(data).hexdigest()}{extension}'
        assets[asset] = data
        output.append('```course-figure\n' + json.dumps({'path': asset, 'alt': alt}, ensure_ascii=False) + '\n```\n')
    output.append(text[cursor:])
    return ''.join(output), assets


def publish_figures(course, assets):
    """Store immutable media before its referencing document is committed."""
    for relative, data in assets.items():
        target = inside(course, relative)
        if target != course.resolve() / relative:
            raise ValueError('Visual asset path must not follow a symbolic link')
        if target.is_file() and target.read_bytes() == data:
            continue
        target.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(dir=target.parent, delete=False) as output:
            temporary = Path(output.name)
        try:
            temporary.write_bytes(data)
            os.replace(temporary, target)
        finally:
            temporary.unlink(missing_ok=True)
