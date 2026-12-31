#!/usr/bin/env python3
"""在本地 Cap 演示页上运行 RainYun.py 的 solve_cap_captcha。

RainYun.py 的 solve_cap_captcha 只负责触发 <cap-widget> 并等待组件完成；
本脚本负责打开演示页、构造 RuntimeContext、调用它，再读取页面状态面板
（.status-panel[data-state]）确认服务端校验结果。

用法:
    scripts/.venv/bin/python scripts/demo_cap_solver.py
环境变量:
    CAP_DEMO_URL       默认 http://localhost:5173
    CAP_VERIFY_TIMEOUT 等待页面校验结果秒数，默认 30
    CHROME_BINARY      指定 Chrome/Chromium 可执行文件（可选）
"""
from __future__ import annotations

import glob
import logging
import os
import shutil
import sys
from pathlib import Path

from selenium import webdriver
from selenium.webdriver.chrome.options import Options
from selenium.webdriver.support.ui import WebDriverWait

sys.path.insert(0, str(Path(__file__).resolve().parent))
from RainYun import RuntimeContext, solve_cap_captcha  # noqa: E402

DEMO_URL = os.environ.get("CAP_DEMO_URL", "http://localhost:5173")
RESULT_TIMEOUT = float(os.environ.get("CAP_VERIFY_TIMEOUT", "30"))

log = logging.getLogger("demo_cap_solver")


def find_chrome() -> str | None:
    env = os.environ.get("CHROME_BINARY")
    if env:
        return env
    for name in ("google-chrome", "chromium", "chromium-browser", "chrome"):
        path = shutil.which(name)
        if path:
            return path
    # 复用已下载的 Chrome for Testing（如 omp puppeteer 的缓存）
    for pattern in (
        "~/.omp/puppeteer/chrome/*/chrome-linux64/chrome",
        "~/.cache/selenium/chrome/*/chrome-linux64/chrome",
    ):
        matches = sorted(glob.glob(os.path.expanduser(pattern)))
        if matches:
            return matches[-1]
    return None


def build_driver() -> webdriver.Chrome:
    options = Options()
    options.add_argument("--headless=new")
    options.add_argument("--no-sandbox")
    options.add_argument("--disable-dev-shm-usage")
    options.add_argument("--window-size=1280,900")
    # Cap instrumentation 脚本跑在隐藏 iframe 里，必须关闭后台定时器节流
    options.add_argument("--disable-background-timer-throttling")
    options.add_argument("--disable-backgrounding-occluded-windows")
    options.add_argument("--disable-renderer-backgrounding")
    chrome = find_chrome()
    if chrome:
        log.info("使用浏览器: %s", chrome)
        options.binary_location = chrome
    return webdriver.Chrome(options=options)


def wait_demo_result(driver: webdriver.Chrome) -> dict | None:
    """等待演示页状态面板进入 success 或 error。"""
    def probe(d):
        return d.execute_script(
            "const p=document.querySelector('.status-panel');"
            "if(!p) return null;"
            "const state=p.getAttribute('data-state');"
            "if(state!=='success' && state!=='error') return null;"
            "return {state,"
            " text:(document.querySelector('.status-panel__text')?.textContent||'').trim(),"
            " detail:(document.querySelector('.status-panel__detail')?.textContent||'').trim()};"
        )

    try:
        return WebDriverWait(driver, RESULT_TIMEOUT).until(probe)
    except Exception:
        return None


def main() -> int:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s - %(levelname)s - %(message)s")
    driver = build_driver()
    try:
        log.info("打开演示页: %s", DEMO_URL)
        driver.get(DEMO_URL)
        ctx = RuntimeContext(
            driver=driver,
            wait=WebDriverWait(driver, 20),
            config={"timeout": 20},
        )
        if not solve_cap_captcha(ctx):
            log.error("solve_cap_captcha 返回 False：组件求解未完成")
            return 1
        result = wait_demo_result(driver)
        if result is None:
            log.error("等待演示页验证结果超时（状态面板未进入 success/error）")
            return 1
        log.info("演示页状态: %s | %s | %s", result["state"], result["text"], result["detail"])
        return 0 if result["state"] == "success" else 1
    finally:
        driver.quit()


if __name__ == "__main__":
    raise SystemExit(main())
