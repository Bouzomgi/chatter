import { Construct } from 'constructs'
import * as route53 from 'aws-cdk-lib/aws-route53'

/**
 * Records for the whole domain: it sends no mail, so mail claiming to be from it
 * should be rejected, and only Amazon issues its certificates (CAA also covers
 * subdomains).
 */
export function addDomainRecords(scope: Construct, zone: route53.IHostedZone): void {
  new route53.TxtRecord(scope, 'SpfRecord', { zone, values: ['v=spf1 -all'] })
  new route53.TxtRecord(scope, 'DmarcRecord', {
    zone,
    recordName: '_dmarc',
    values: ['v=DMARC1; p=reject; sp=reject; adkim=s; aspf=s'],
  })
  new route53.CaaAmazonRecord(scope, 'CaaRecord', { zone })
}
