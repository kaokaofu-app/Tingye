"""生产入口。沿用 DeepTutor 原始工作台，只安装听页访客访问策略。"""

from deeptutor.api.main import app
from guest_policy import install_guest

install_guest(app)
