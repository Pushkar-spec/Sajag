"""Phone-condition augmentation for eye and mouth crops (tf.data, train split only).

Brightness ±40 %, contrast ±30 %, Gaussian noise, motion blur, ±15° rotation, horizontal flip,
glasses-glare patches, JPEG quality 40–90 and a low-light/gamma pass (night driving), per
docs/MODELS_AND_TRAINING.md §2. Works on float32 images in 0–255.
"""

from __future__ import annotations


def make_augment(size: int):
    import tensorflow as tf

    rot = tf.keras.layers.RandomRotation(15 / 360, fill_mode="reflect")

    def motion_blur(img):
        k = tf.random.uniform([], 1, 4, dtype=tf.int32) * 2 + 1  # 3, 5 or 7 px
        horiz = tf.random.uniform([]) < 0.5
        kern = tf.ones([k, 1, 1, 1]) / tf.cast(k, tf.float32)
        kern = tf.cond(horiz, lambda: tf.transpose(kern, [1, 0, 2, 3]), lambda: kern)
        kern = tf.tile(kern, [1, 1, 3, 1])
        return tf.nn.depthwise_conv2d(img[None], kern, [1, 1, 1, 1], "SAME")[0]

    def glare(img):
        yy, xx = tf.meshgrid(
            tf.range(size, dtype=tf.float32), tf.range(size, dtype=tf.float32), indexing="ij"
        )
        cx = tf.random.uniform([], 0, size)
        cy = tf.random.uniform([], 0, size)
        r = tf.random.uniform([], size * 0.05, size * 0.2)
        spot = tf.exp(-((xx - cx) ** 2 + (yy - cy) ** 2) / (2 * r * r))
        return img + spot[..., None] * tf.random.uniform([], 80, 220)

    def aug(img, label):
        img = tf.image.random_flip_left_right(img)
        img = rot(img[None], training=True)[0]
        img = img * tf.random.uniform([], 0.6, 1.4)  # brightness ±40 %
        mean = tf.reduce_mean(img)
        img = (img - mean) * tf.random.uniform([], 0.7, 1.3) + mean  # contrast ±30 %
        img = tf.cond(tf.random.uniform([]) < 0.3, lambda: motion_blur(img), lambda: img)
        img = tf.cond(tf.random.uniform([]) < 0.15, lambda: glare(img), lambda: img)
        # Low light: darken with a gamma curve, then sensor noise dominates.
        img = tf.cond(
            tf.random.uniform([]) < 0.25,
            lambda: 255.0 * tf.pow(tf.clip_by_value(img, 0, 255) / 255.0, tf.random.uniform([], 1.5, 3.0)),
            lambda: img,
        )
        img = img + tf.random.normal(tf.shape(img), 0, tf.random.uniform([], 0, 12))
        img = tf.clip_by_value(img, 0, 255)
        img = tf.image.random_jpeg_quality(tf.cast(img, tf.uint8), 40, 90)
        img = tf.cast(img, tf.float32)
        # Keep greyscale: augmentations above are channel-identical except JPEG chroma, so re-grey.
        g = tf.reduce_mean(img, axis=-1, keepdims=True)
        img = tf.ensure_shape(tf.tile(g, [1, 1, 3]), [size, size, 3])
        return img, label

    return aug
