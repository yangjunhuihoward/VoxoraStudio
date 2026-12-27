"""Publisher artifacts for the Windows x64 Kokoro runtime. No pip or build hooks."""

UPSTREAM = {
    'cpython': (
        'https://github.com/astral-sh/python-build-standalone/releases/download/20261215/cpython-3.12.16%2B20261215-x86_64-pc-windows-msvc-install_only_stripped.tar.gz',
        22404750, '51ce1061f62891598a63d3adefd55d4e6381ac82f2d2dbc7fe352511789831da',
    ),
    'addict': (
        'https://files.pythonhosted.org/packages/6a/00/b08f23b7d7e1e14ce01419a467b583edbb93c6cdb8654e54a9cc579cd61f/addict-2.4.0-py3-none-any.whl',
        3832, '249bb56bbfd3cdc2a004ea0ff4c2b6ddc84d53bc2194761636eb314d5cfa5dfc',
    ),
    'cn2an': (
        'https://files.pythonhosted.org/packages/1c/3d/3e04a822b8615904269f7126d8b019ae5c3b5c3c78397ec8bab056b02099/cn2an-0.5.22-py3-none-any.whl',
        224956, 'cba4c8f305b43da01f50696047cca3116c727424ac62338da6a3426e01454f3e',
    ),
    'flatbuffers': (
        'https://files.pythonhosted.org/packages/e6/7f/bcc7654037a71c703a330be75a85a76b0b548c8d0edbfe092a662d268724/flatbuffers-26.12.11-py3-none-any.whl',
        30962, 'd66fbef33012bcb895eed8254f91ced8c3d5ef4ed6019ae3fe96195edd53e6b3',
    ),
    'misaki': (
        'https://files.pythonhosted.org/packages/82/ec/0ee4110ddb54278b8f21c40a140370ae8f687036c4edf578316602697c56/misaki-0.9.4-py3-none-any.whl',
        3617774, '90e2eeb169786c014c429e5058d2ea6bcd02d651f2a24450ba6c9ffc0f8da15a',
    ),
    'numpy': (
        'https://files.pythonhosted.org/packages/36/fa/8c9210162ca1b88529ab76b41ba02d433fd54fecaf6feb70ef9f124683f1/numpy-2.2.6-cp312-cp312-win_amd64.whl',
        12614190, 'c1f9540be57940698ed329904db803cf7a402f3fc200bfe599334c9bd84a40b2',
    ),
    'onnxruntime': (
        'https://files.pythonhosted.org/packages/a9/3e/27039badc39a1b01628b6b40b1ff1bf4a886e6dfb2f311c483606b7c86f7/onnxruntime-1.32.0-cp312-cp312-win_amd64.whl',
        16698767, 'efe7456952c243a05a53d5b8732953625144642c2f3989094277f6217f0c0c40',
    ),
    'ordered-set': (
        'https://files.pythonhosted.org/packages/33/55/af02708f230eb77084a299d7b08175cff006dea4f2721074b92cdb0296c0/ordered_set-4.1.0-py3-none-any.whl',
        7634, '046e1132c71fcf3330438a539928932caf51ddbc582496833e23de611de14562',
    ),
    'packaging': (
        'https://files.pythonhosted.org/packages/ba/7b/5504f91c9c2733f693d7759e50ede5d27119d4da7e5836c46d3b5ff81d56/packaging-26.4-py3-none-any.whl',
        140049, '81383611a09c1bc0b08b76e0fd5829d7c6824c65b27a6aee339da133f4233ea2',
    ),
    'proces': (
        'https://files.pythonhosted.org/packages/6f/88/06cc0c7d890ed8d7e16ef0e56880dea516a21643fb1f3a69a50f4cc6f716/proces-0.1.7-py3-none-any.whl',
        137718, '308325bbc96877263f06e57e5e9c760c4b42cc722887ad60be6b18fc37d68762',
    ),
    'protobuf': (
        'https://files.pythonhosted.org/packages/42/58/ad17a11e101083565f338e9d21aa31bff4a10a81cbfec25f3dc6153bee11/protobuf-7.37.1-cp310-abi3-win_amd64.whl',
        473735, '95e9203bdda228df098d4edee78602d00d31939189cddebd488e2c3990834cc8',
    ),
    'pypinyin': (
        'https://files.pythonhosted.org/packages/56/b3/22faa9366922669d356cb01edf1daae4d7bc8cdbe9738c4e3c8d6eb6bc03/pypinyin-0.56.0-py2.py3-none-any.whl',
        855311, '6b7d286e06e362ad8a099112e0b53ab0159fb9e6239940f50b27b2873eba24fa',
    ),
    'pypinyin-dict': (
        'https://files.pythonhosted.org/packages/41/8f/add772a61256a9ac91d95bf5ec3dffc1de97c8e5da53d40655044b2e1509/pypinyin_dict-0.9.0-py2.py3-none-any.whl',
        9506709, '10cfbe40af87d704b867533177be8cd72837da9e224755dd275798e88097067a',
    ),
    'regex': (
        'https://files.pythonhosted.org/packages/15/ee/4efa8264ef25ce7d51d31ec8c5f116b7851ccc111d2d80ec7323a88072f8/regex-2026.12.23-cp312-cp312-win_amd64.whl',
        286207, 'e9ec1bc6e7321f303a6230d53cf82cc384addd89f23ddcba55833a58c52dadc6',
    ),
    'jieba': (
        'https://files.pythonhosted.org/packages/c6/cb/18eeb235f833b726522d7ebed54f2278ce28ba9438e3135ab0278d9792a2/jieba-0.42.1.tar.gz',
        19214172, '055ca12f62674fafed09427f176506079bc135638a14e23e25be909131928db2',
    ),
    'jieba-notice': (
        'https://raw.githubusercontent.com/fxsjy/jieba/1e20c89b66f56c9301b0feed211733ffaa1bd72a/LICENSE',
        1075, '18ba0984839f85853b29fadaf992f7dba8fd0ca0fbeae34de2b8735222dc7a37',
    ),
    'ordered-set-notice': (
        'https://files.pythonhosted.org/packages/4c/ca/bfac8bc689799bcca4157e0e0ced07e70ce125193fc2e166d2e685b7e2fe/ordered-set-4.1.0.tar.gz',
        12826, '694a8e44c87657c59292ede72891eb91d34131f6531463aab3009191c77364a8',
    ),
}

# Microsoft-signed prerequisite. It is never mirrored or executed by Voxora.
VC_REDIST = (
    'https://download.visualstudio.microsoft.com/download/pr/c5d455ba-0384-409f-a5c4-c8faba4b0205/7ACA0477C32519E54D888102ECF02495C8C05F83D61858A73BF75958DDC29835/VC_redist.x64.exe',
    18863152, '7aca0477c32519e54d888102ecf02495c8c05f83d61858a73bf75958ddc29835',
)
VC_MINIMUM = (14, 52, 37025, 0)
