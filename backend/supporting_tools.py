"""Pinned Windows vision Tools shared by inventory, installer and processing."""

from dataclasses import dataclass


VISION_RUNTIME = "supporting-vision-1"
OCR = "paddleocr-pp-ocrv5"
SCENES = "pyscenedetect"
TRACKING = "opencv-tracking"


@dataclass(frozen=True)
class VisionTool:
    label: str
    publisher: str
    capability: str
    release: str
    revision: str
    source: str
    license_url: str
    license: str


VISION_TOOLS = {
    OCR: VisionTool("PaddleOCR · PP-OCRv5 Mobile", "PaddlePaddle", "optical_character_recognition",
                    "5", "e6f4fa85f00e168c862bc462aebca69eef9b3d3d.ed152b8b495f84de93cda5709d768548a9127622",
                    "https://huggingface.co/PaddlePaddle/PP-OCRv5_mobile_rec_onnx/tree/ed152b8b495f84de93cda5709d768548a9127622",
                    "https://github.com/PaddlePaddle/PaddleOCR/blob/v3.3.2/LICENSE", "Apache-2.0"),
    SCENES: VisionTool("PySceneDetect", "PySceneDetect", "scene_detection", "0.7.4", "0.7.4",
                       "https://pypi.org/project/scenedetect-headless/0.7.4/",
                       "https://www.scenedetect.com/license/", "BSD-3-Clause"),
    TRACKING: VisionTool("OpenCV · Subject tracking", "OpenCV", "subject_tracking", "4.15.0-dev", "252f66b90b4e94fffc0d880110e4dee5fbec9528",
                         "https://github.com/opencv/opencv/tree/252f66b90b4e94fffc0d880110e4dee5fbec9528",
                         "https://github.com/opencv/opencv/blob/252f66b90b4e94fffc0d880110e4dee5fbec9528/LICENSE", "Apache-2.0"),
}

# SHA-256 pins include both checkpoints and the official inference configuration.
OCR_FILES = (
    ("det.onnx", "det", "e6f4fa85f00e168c862bc462aebca69eef9b3d3d", "inference.onnx",
     4826518, "a431985659dc921974177a95adcfbb90fd9e51989a5e04d70d0b75f597b6e61d"),
    ("det.yml", "det", "e6f4fa85f00e168c862bc462aebca69eef9b3d3d", "inference.yml",
     903, "98069072e1b6b37d727fd9d9f11725faa46d6ea0de012f2ed26caea011c37699"),
    ("rec.onnx", "rec", "ed152b8b495f84de93cda5709d768548a9127622", "inference.onnx",
     16534782, "da72dc72ca4dc220df0dfde68c1dedc31c58d3e76a25871122e5056227d50092"),
    ("rec.yml", "rec", "ed152b8b495f84de93cda5709d768548a9127622", "inference.yml",
     148345, "5dfeb2777f6d0db8177d8128a8acfcf6e6276dc4ac73ea3bf0dc06d6a5e85d8e"),
)


def marker(tool):
    return (VISION_TOOLS[tool].revision + "\n").encode("ascii")
