resource "aws_s3_bucket" "media" {
  bucket        = "${var.name}-media"
  force_destroy = true # sandbox: allow clean destroy even if objects exist
  tags          = var.tags
}

resource "aws_s3_bucket_public_access_block" "media" {
  bucket                  = aws_s3_bucket.media.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_server_side_encryption_configuration" "media" {
  bucket = aws_s3_bucket.media.id
  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm = "aws:kms"
    }
  }
}

resource "aws_s3_bucket_cors_configuration" "media" {
  bucket = aws_s3_bucket.media.id
  cors_rule {
    allowed_methods = ["GET", "PUT", "HEAD"]
    # Sandbox reaches the app via the ALB DNS over HTTP, so allow any origin
    # until a real domain is wired. Tighten to the FQDN in production.
    allowed_origins = var.domain_name == "" ? ["*"] : ["https://${var.domain_name}"]
    allowed_headers = ["*"]
    expose_headers  = ["ETag"]
    max_age_seconds = 3000
  }
}
