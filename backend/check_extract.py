import os, runpy
from pathlib import Path
os.environ["UI_CASE"]="extract"
runpy.run_path(str(Path(__file__).with_name("check_ui.py")),run_name="__main__")
