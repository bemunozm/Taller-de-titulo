"""Limpieza de la evidencia que las versiones anteriores dejaron en el volumen del worker
(JPG con el cuadro, `.json` con la patente en claro, crops): se borran al arrancar el manager."""
from pathlib import Path

import pytest

from lpr.api import manager
from lpr.settings import Settings
from lpr.utils.legacy_evidence import purge_legacy_evidence


def _touch(path: Path, size=10):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(b'x' * size)
    return path


def _volume(root: Path):
    return [
        _touch(root / 'cam-1_det_1700000000.jpg', 100),
        _touch(root / 'cam-1_det_1700000000.jpg.json', 50),
        _touch(root / 'crops' / 'cam-1_crop_high_1700000000.jpg', 30),
        _touch(root / 'frames' / 'a.JPEG', 20),
        _touch(root / 'frames' / 'deep' / 'b.png', 20),
    ]


def test_borra_las_fotos_y_los_json_en_todo_el_arbol(tmp_path):
    files = _volume(tmp_path)
    result = purge_legacy_evidence(str(tmp_path))
    assert result == {'deleted': 5, 'freed_bytes': 220, 'failed': 0}
    assert not any(f.exists() for f in files)
    assert (tmp_path / 'crops').is_dir() and (tmp_path / 'frames' / 'deep').is_dir()   # los directorios quedan


def test_no_toca_lo_que_no_es_evidencia(tmp_path):
    _volume(tmp_path)
    keep = [_touch(tmp_path / '.gitkeep', 0), _touch(tmp_path / 'notas.txt'), _touch(tmp_path / 'crops' / 'x.db')]
    purge_legacy_evidence(str(tmp_path))
    assert all(k.exists() for k in keep)


@pytest.mark.parametrize('directory', ['', None, 'no/existe/nunca'])
def test_directorio_vacio_o_inexistente_no_es_un_error(directory):
    assert purge_legacy_evidence(directory) == {'deleted': 0, 'freed_bytes': 0, 'failed': 0}


def test_un_archivo_que_no_se_puede_borrar_no_detiene_el_resto(tmp_path, monkeypatch):
    files = _volume(tmp_path)
    real_unlink = Path.unlink

    def flaky(self, *a, **k):
        if self.name.endswith('.json'):
            raise PermissionError('sin permiso')
        return real_unlink(self, *a, **k)

    monkeypatch.setattr(Path, 'unlink', flaky)
    result = purge_legacy_evidence(str(tmp_path))
    assert result['deleted'] == 4 and result['failed'] == 1
    assert files[1].exists() and not files[0].exists() and not files[4].exists()


def test_el_manager_la_corre_sobre_LPR_DETECTIONS_DIR(tmp_path, monkeypatch):
    files = _volume(tmp_path)
    monkeypatch.setattr(manager.settings, 'LPR_DETECTIONS_DIR', str(tmp_path))
    manager._legacy_cleanup()
    assert not any(f.exists() for f in files)


def test_el_manager_no_cae_si_la_limpieza_falla(monkeypatch):
    def boom(_directory):
        raise RuntimeError('disco')

    monkeypatch.setattr(manager, 'purge_legacy_evidence', boom)
    manager._legacy_cleanup()          # no lanza: solo loguea


def test_un_env_viejo_con_cloudinary_y_retencion_sigue_arrancando():
    """Settings rechaza variables extra del .env: las retiradas siguen declaradas (sin efecto)."""
    s = Settings(CLOUDINARY_CLOUD_NAME='x', CLOUDINARY_UPLOAD=True, LPR_RETENTION_DAYS=7,
                 LPR_SAVE_CROPS_DIR='./c', LPR_SAVE_FRAMES_DIR='./f')
    assert s.LPR_EVIDENCE_JPEG_QUALITY == 90


@pytest.mark.parametrize('quality, ok', [(90, True), (100, True), (50, True), (49, False), (101, False)])
def test_la_calidad_jpeg_de_evidencia_tiene_rango(quality, ok):
    if ok:
        assert Settings(LPR_EVIDENCE_JPEG_QUALITY=quality).LPR_EVIDENCE_JPEG_QUALITY == quality
    else:
        with pytest.raises(Exception):
            Settings(LPR_EVIDENCE_JPEG_QUALITY=quality)


# --------------------------------------------------------------------------
# Barrera de ruta: un LPR_DETECTIONS_DIR mal configurado no debe vaciar el contenedor
# --------------------------------------------------------------------------
def test_no_borra_en_un_directorio_con_codigo(tmp_path):
    from lpr.utils.legacy_evidence import purge_legacy_evidence
    package = tmp_path / 'paquete'
    package.mkdir()
    (package / '__init__.py').write_text('')
    (package / 'config.json').write_text('{}')
    assert purge_legacy_evidence(str(package)) == {'deleted': 0, 'freed_bytes': 0, 'failed': 0}
    assert (package / 'config.json').exists()


def test_no_borra_en_la_raiz_ni_en_el_home(tmp_path, monkeypatch):
    from pathlib import Path

    from lpr.utils.legacy_evidence import unsafe_purge_root
    assert unsafe_purge_root(Path(tmp_path.anchor))
    monkeypatch.setattr(Path, 'home', classmethod(lambda cls: tmp_path))
    assert unsafe_purge_root(tmp_path)
    evidence = tmp_path / 'detecciones'
    evidence.mkdir()
    assert unsafe_purge_root(evidence) == ''
