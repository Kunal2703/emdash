output "certificate_arn" { value = aws_acm_certificate.this.arn }
output "validation_records" {
  description = "Add these CNAME(s) in Cloudflare (DNS-only) to validate the cert."
  value = [for o in aws_acm_certificate.this.domain_validation_options : {
    name = o.resource_record_name, type = o.resource_record_type, value = o.resource_record_value
  }]
}
