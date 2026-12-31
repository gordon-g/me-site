#!/usr/bin/env python3
# 微信公众号草稿箱推送（纯 urllib，无外部依赖）
# 用法: push_wechat.py <封面png> <正文html> <标题> [摘要]
import sys, os, json, re, urllib.request, urllib.error

ENV_PATH = os.path.expanduser("~/.wechat_publisher.env")
API = "https://api.weixin.qq.com/cgi-bin"

def trunc_b(s, n):
    b = s.encode("utf-8")
    if len(b) <= n:
        return s
    cut = b[:max(0, n - 3)]
    while cut and (cut[-1] & 0xC0) == 0x80:
        cut = cut[:-1]
    return cut.decode("utf-8", "ignore") + "\u2026"

def load_creds():
    appid = secret = None
    with open(ENV_PATH, "r", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if line.startswith("#") or not line:
                continue
            m = re.match(r'export\s+(\w+)="(.+)"', line)
            if not m:
                continue
            k, v = m.group(1), m.group(2)
            if k == "WECHAT_APPID":
                appid = v
            elif k == "WECHAT_SECRET":
                secret = v
    return appid, secret

def http_json(url, data=None, headers=None, binary=None):
    req = urllib.request.Request(url, data=data, headers=headers or {})
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            return json.loads(r.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        body = e.read().decode("utf-8", "ignore")
        try:
            return json.loads(body)
        except Exception:
            return {"errcode": -1, "errmsg": body}

def get_token(appid, secret):
    url = f"{API}/token?grant_type=client_credential&appid={appid}&secret={secret}"
    d = http_json(url)
    if "access_token" not in d:
        raise SystemExit(f"获取 token 失败: {d}")
    return d["access_token"]

def upload_image(token, path):
    url = f"{API}/material/add_material?access_token={token}&type=image"
    boundary = "----wxbpushboundary"
    with open(path, "rb") as f:
        raw = f.read()
    body = b""
    body += f"--{boundary}\r\n".encode()
    body += b'Content-Disposition: form-data; name="media"; filename="cover.png"\r\n'
    body += b"Content-Type: image/png\r\n\r\n"
    body += raw
    body += f"\r\n--{boundary}--\r\n".encode()
    headers = {"Content-Type": f"multipart/form-data; boundary={boundary}",
               "Content-Length": str(len(body))}
    d = http_json(url, data=body, headers=headers)
    if "media_id" not in d:
        raise SystemExit(f"上传封面失败: {d}")
    return d["media_id"]


def upload_content_image(token, path):
    """上传正文内嵌图片（media/uploadimg），返回可用于正文的 mmbiz 永久地址。
    限制：仅 jpg/png，单张 ≤ 1MB。"""
    url = f"{API}/media/uploadimg?access_token={token}"
    boundary = "----wxbcontentboundary"
    with open(path, "rb") as f:
        raw = f.read()
    if len(raw) > 1024 * 1024:
        raise SystemExit(f"正文图超过 1MB 限制：{path}（{len(raw)//1024} KB）")
    fn = os.path.basename(path)
    ext = os.path.splitext(fn)[1].lower()
    ctype = "image/png" if ext == ".png" else "image/jpeg"
    body = b""
    body += f"--{boundary}\r\n".encode()
    body += f'Content-Disposition: form-data; name="media"; filename="{fn}"\r\n'.encode()
    body += f"Content-Type: {ctype}\r\n\r\n".encode()
    body += raw
    body += f"\r\n--{boundary}--\r\n".encode()
    headers = {"Content-Type": f"multipart/form-data; boundary={boundary}",
               "Content-Length": str(len(body))}
    d = http_json(url, data=body, headers=headers)
    if "url" not in d:
        raise SystemExit(f"上传正文图片失败: {d}（{fn}）")
    return d["url"]


def inject_figs(token, content, html_path):
    """把正文里的 __FIG_n__ 占位符换成微信图床地址。"""
    if "__FIG_" not in content:
        return content
    manifest = os.path.splitext(html_path)[0] + ".figs.json"
    if not os.path.exists(manifest):
        raise SystemExit("正文含插图占位符，但找不到 .figs.json 清单，拒绝推送（会推出裂图）。")
    with open(manifest, "r", encoding="utf-8") as f:
        figs = json.load(f)
    for it in figs:
        ph = it.get("placeholder")
        p = it.get("path")
        if not ph or ph not in content:
            continue
        if not os.path.exists(p):
            raise SystemExit(f"插图文件不存在: {p}")
        u = upload_content_image(token, p)
        content = content.replace(ph, u)
        print(f"插图 {os.path.basename(p)} → {u[:58]}…")
    left = re.findall(r"__FIG_\d+__", content)
    if left:
        raise SystemExit(f"仍有未替换的占位符: {set(left)}，拒绝推送。")
    return content

def add_draft(token, article):
    url = f"{API}/draft/add?access_token={token}"
    payload = json.dumps({"articles": [article]}, ensure_ascii=False).encode("utf-8")
    return http_json(url, data=payload, headers={"Content-Type": "application/json"})

def batchget(token, count=20):
    url = f"{API}/draft/batchget?access_token={token}"
    payload = json.dumps({"offset": 0, "count": count, "no_content": 1},
                         ensure_ascii=False).encode("utf-8")
    return http_json(url, data=payload, headers={"Content-Type": "application/json"})

def main():
    if len(sys.argv) < 4:
        raise SystemExit("用法: push_wechat.py <封面> <html> <标题> [摘要]")
    cover, html_path, title = sys.argv[1], sys.argv[2], sys.argv[3]
    digest = sys.argv[4] if len(sys.argv) > 4 else ""

    appid, secret = load_creds()
    # === 安全闸：只允许推到 4P精准营养 (wx815cff) ===
    if not (appid or "").startswith("wx815cff"):
        raise SystemExit(f"安全闸中止：当前 AppID 前 8 位不是 wx815cff（实得 {appid}），拒绝推送。")

    title = trunc_b(title, 64)
    digest = trunc_b(digest, 120)

    with open(html_path, "r", encoding="utf-8") as f:
        content = f.read()

    token = get_token(appid, secret)
    print(f"token ok, appid={appid}")

    media_id = upload_image(token, cover)
    print(f"封面 media_id={media_id}")

    content = inject_figs(token, content, html_path)

    article = {
        "title": title,
        "author": "\u90ed\u5b50",  # 郭子
        "digest": digest,
        "content": content,
        "thumb_media_id": media_id,
        "need_open_comment": 0,
        "only_fans_can_comment": 0,
    }
    add = add_draft(token, article)
    if "media_id" not in add:
        raise SystemExit(f"draft/add 失败: {add}")
    new_id = add["media_id"]
    print(f"草稿创建 media_id={new_id}")

    # === 校验：batchget 字段为 item + content.news_item ===
    bg = batchget(token)
    item = None
    for it in (bg.get("item") or bg.get("item_list") or []):
        if it.get("media_id") == new_id:
            item = it["content"]["news_item"][0]
            break
    if not item:
        raise SystemExit(f"校验失败：batchget 未找到刚创建的草稿。bg={bg}")
    ok = (item.get("author") == "\u90ed\u5b50"
          and item.get("thumb_media_id") == media_id
          and item.get("title") == title)
    print(f"校验 author={item.get('author')} title={item.get('title')} thumb={item.get('thumb_media_id')}")
    if ok:
        print("PUSH_OK media_id=" + new_id)
    else:
        print("PUSH_WARN 校验未完全通过，请手动核对草稿箱。")

if __name__ == "__main__":
    main()
