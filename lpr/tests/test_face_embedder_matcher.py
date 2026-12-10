"""AdaFace wrapper and 1:N matcher (`lpr/face/embedder.py`, `lpr/face/matcher.py`)."""
import numpy as np
import pytest
from face_doubles import FakeEmbedderSession

from lpr.face import matcher as mt
from lpr.face.embedder import AdaFaceEmbedder, l2_normalize, preprocess


def crop(b=10, g=100, r=200) -> np.ndarray:
    img = np.zeros((112, 112, 3), np.uint8)
    img[..., 0], img[..., 1], img[..., 2] = b, g, r
    return img


# ----------------------------------------------------------------------------
# embedder
# ----------------------------------------------------------------------------
def test_embeddings_are_l2_normalized_512d():
    emb = AdaFaceEmbedder(FakeEmbedderSession())
    out = emb.embed([crop(), crop(50, 60, 70), crop(200, 10, 90)])
    assert out.shape == (3, 512) and out.dtype == np.float32
    assert np.allclose(np.linalg.norm(out, axis=1), 1.0, atol=1e-5)
    assert not np.allclose(out[0], out[1])
    assert emb.embed([]).shape == (0, 512)


def test_two_output_graph_uses_the_first_output():
    one = AdaFaceEmbedder(FakeEmbedderSession(two_outputs=False)).embed([crop()])
    two = AdaFaceEmbedder(FakeEmbedderSession(two_outputs=True)).embed([crop()])
    assert two.shape == (1, 512) and np.allclose(one, two, atol=1e-5)


def test_default_color_order_is_bgr_normalized_to_minus1_1():
    blob = preprocess(crop(10, 100, 200))
    assert blob.shape == (3, 112, 112) and blob.dtype == np.float32
    assert blob[0, 0, 0] == pytest.approx((10 / 255 - 0.5) / 0.5)      # channel 0 stays B
    assert blob[2, 0, 0] == pytest.approx((200 / 255 - 0.5) / 0.5)


def test_rgb_option_swaps_the_channels_and_changes_the_embedding():
    rgb = preprocess(crop(10, 100, 200), 'rgb')
    assert rgb[0, 0, 0] == pytest.approx((200 / 255 - 0.5) / 0.5)
    session = FakeEmbedderSession()
    a = AdaFaceEmbedder(session, 'bgr').embed([crop()])
    b = AdaFaceEmbedder(session, 'rgb').embed([crop()])
    assert not np.allclose(a, b)
    with pytest.raises(ValueError):
        AdaFaceEmbedder(session, 'gray')


def test_wrong_size_crop_is_rejected():
    with pytest.raises(ValueError):
        preprocess(np.zeros((100, 100, 3), np.uint8))


def test_fixed_batch_graph_is_fed_in_chunks_of_that_size():
    session = FakeEmbedderSession(batch=1)
    out = AdaFaceEmbedder(session).embed([crop(1), crop(2), crop(3)])
    assert out.shape == (3, 512) and [f.shape[0] for f in session.feeds] == [1, 1, 1]


def test_l2_normalize_keeps_zero_vectors_finite():
    out = l2_normalize(np.zeros((1, 4)))
    assert np.all(np.isfinite(out))


# ----------------------------------------------------------------------------
# matcher
# ----------------------------------------------------------------------------
def unit_basis(n: int = 4, dim: int = 512) -> np.ndarray:
    q, _ = np.linalg.qr(np.random.default_rng(11).standard_normal((dim, n)))
    return q.T.astype(np.float32)      # n orthonormal vectors


def at(vector, other, similarity: float) -> np.ndarray:
    """A unit vector with cosine `similarity` to `vector` (`other` is orthogonal to it)."""
    return similarity * vector + np.sqrt(1 - similarity ** 2) * other


@pytest.fixture
def basis():
    return unit_basis()


@pytest.fixture
def gallery(basis):
    return mt.FaceGallery.from_mapping({'ana': basis[0][None], 'beto': basis[1][None]})


def test_identifies_with_majority_threshold_and_margin(gallery, basis):
    queries = [at(basis[0], basis[2], s) for s in (0.8, 0.75, 0.7)]
    result = mt.FaceMatcher(gallery).match(queries)
    assert result.identity_id == 'ana' and result.reason == mt.REASON_IDENTIFIED
    assert result.votes == 3 and result.frames == 3
    assert result.score == pytest.approx(0.75, abs=1e-3) and result.margin > 0.6


def test_no_majority_means_unidentified(gallery, basis):
    queries = [basis[0], basis[0], basis[1], basis[1]]          # 2 vs 2, each strongly matching
    result = mt.FaceMatcher(gallery).match(queries)
    assert result.identity_id is None and result.reason == mt.REASON_NO_MAJORITY and result.votes == 2


def test_majority_requires_strictly_more_than_half(basis):
    four = mt.FaceGallery.from_mapping({f'p{i}': basis[i][None] for i in range(4)})
    result = mt.FaceMatcher(four).match([basis[0], basis[1], basis[2], basis[3]])   # 1 vote of 4 each
    assert result.reason == mt.REASON_NO_MAJORITY and result.identity_id is None


def test_low_mean_similarity_means_unidentified(gallery, basis):
    queries = [at(basis[0], basis[2], 0.3)] * 3
    result = mt.FaceMatcher(gallery, threshold=0.45).match(queries)
    assert result.identity_id is None and result.reason == mt.REASON_LOW_SCORE
    assert result.candidate_id == 'ana' and result.score == pytest.approx(0.3, abs=1e-3)


def test_mean_similarity_is_over_all_frames_not_only_the_winning_ones(gallery, basis):
    # 2 of 3 frames are great, the third is a miss: the mean is (1 + 1 + 0.1) / 3 = 0.70. It passes 0.5
    # and fails 0.8. Never compare against 0.7 itself: the mean lands on either side of it depending on
    # floating point rounding, which made this test fail on some machines.
    queries = [basis[0], basis[0], at(basis[0], basis[2], 0.1)]
    assert mt.FaceMatcher(gallery, threshold=0.5).match(queries).identity_id == 'ana'
    assert mt.FaceMatcher(gallery, threshold=0.8).match(queries).reason == mt.REASON_LOW_SCORE


def test_two_similar_identities_without_margin_are_not_identified(basis):
    twin = at(basis[0], basis[3], 0.95)
    gallery = mt.FaceGallery.from_mapping({'ana': basis[0][None], 'gemela': twin[None]})
    result = mt.FaceMatcher(gallery, threshold=0.45, min_margin=0.08).match([basis[0]] * 3)
    assert result.identity_id is None and result.reason == mt.REASON_LOW_MARGIN
    assert result.candidate_id == 'ana' and result.margin == pytest.approx(0.05, abs=1e-3)
    assert mt.FaceMatcher(gallery, threshold=0.45, min_margin=0.04).match([basis[0]] * 3).identity_id == 'ana'


def test_empty_gallery_and_no_frames(basis):
    empty = mt.FaceMatcher(mt.FaceGallery())
    assert empty.match([basis[0]]).reason == mt.REASON_EMPTY_GALLERY
    assert empty.match([basis[0]]).identity_id is None
    full = mt.FaceMatcher(mt.FaceGallery.from_mapping({'ana': basis[0][None]}))
    result = full.match(np.zeros((0, 512), np.float32))
    assert result.identity_id is None and result.frames == 0 and result.reason == mt.REASON_NO_FRAMES


def test_single_identity_gallery_measures_margin_against_zero(basis):
    gallery = mt.FaceGallery.from_mapping({'ana': basis[0][None]})
    result = mt.FaceMatcher(gallery).match([at(basis[0], basis[2], 0.7)] * 3)
    assert result.identity_id == 'ana' and result.margin == pytest.approx(0.7 - mt.NO_COMPETITOR_SIMILARITY, abs=1e-3)


def test_identity_score_is_its_best_vector(basis):
    gallery = mt.FaceGallery.from_mapping({'ana': np.stack([basis[3], basis[0]]), 'beto': basis[1][None]})
    assert mt.FaceMatcher(gallery).match([basis[0]] * 3).identity_id == 'ana'


def test_unnormalized_inputs_are_normalized(gallery, basis):
    assert mt.FaceMatcher(gallery).match([basis[0] * 7.0] * 3).identity_id == 'ana'


def test_vote_tie_goes_to_the_higher_mean_similarity(basis):
    # 3 frames, ana wins 1 frame, beto wins 2 -> beto majority
    gallery = mt.FaceGallery.from_mapping({'ana': basis[0][None], 'beto': basis[1][None]})
    result = mt.FaceMatcher(gallery, threshold=0.1, min_margin=0.0).match([basis[0], basis[1], basis[1]])
    assert result.candidate_id == 'beto' and result.votes == 2
